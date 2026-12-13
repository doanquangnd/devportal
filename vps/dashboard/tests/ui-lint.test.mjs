/* UI lint (UI-01, UI-10): giữ hệ thống giao diện đúng đặc tả. Chỉ đọc file, không cần trình duyệt.
 * Kiểm: phông tự lưu, tương phản màu ≥ 4.5:1 ở cả hai giao diện, không CDN phông. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const DASH = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, DASH), 'utf8');
const CSS = read('assets/app.css');
const pageCss = () => (existsSync(new URL('assets/css/', DASH)) ? readdirSync(new URL('assets/css/', DASH)).filter((f) => f.endsWith('.css')).map((f) => 'assets/css/' + f) : []);

/** Khối khai báo token: nội dung giữa { } của selector khớp `selRe` (khối token không lồng nhau). */
function block(css, selRe) {
  const m = css.match(new RegExp(selRe.source + '\\s*\\{([^}]*)\\}', 'm'));
  assert.ok(m, 'không thấy khối ' + selRe);
  return m[1];
}
const tokens = (body) => Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9A-Fa-f]{6})\b/g)].map((m) => [m[1], m[2].toUpperCase()]));
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const LIGHT = tokens(block(CSS, /^:root/m));
const DARK_MEDIA = tokens(block(CSS, /:root:not\(\[data-theme=light\]\)/));
const DARK_FORCED = tokens(block(CSS, /:root\[data-theme=dark\]/));
const DARK = { ...LIGHT, ...DARK_FORCED };

const PAIRS = [['ink', 'bg'], ['ink', 'surface'], ['ink-2', 'surface'], ['ink-2', 'bg'], ['ink-2', 'table-head'], ['ink-2', 'hover'],
  ['action', 'surface'], ['action-ink', 'action'], ['action', 'info-bg'], ['ok', 'ok-bg'], ['warn', 'warn-bg'], ['bad', 'bad-bg'],
  ['menu-ink', 'menu-bg'], ['menu-muted', 'menu-bg'], ['menu-ink', 'menu-sel'], ['log-ink', 'log-bg'], ['on-badge', 'badge-bad']];

test('bốn khối @font-face trỏ tới file có thật, weight 100 900', () => {
  const faces = [...CSS.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(faces.length >= 4, 'cần ≥ 4 @font-face, có ' + faces.length);
  for (const f of faces) {
    assert.match(f, /font-weight:\s*100 900/);
    const file = f.match(/url\(([^)]+\.woff2)\)/)?.[1];
    assert.ok(file, 'thiếu url woff2: ' + f);
    assert.ok(existsSync(new URL('assets/' + file, DASH)), 'thiếu file phông ' + file);
  }
  for (const n of ['Inter-latin', 'Inter-vietnamese', 'JetBrainsMono-latin', 'JetBrainsMono-vietnamese']) assert.ok(CSS.includes(`fonts/${n}.woff2`), n);
});

test('không gọi CDN phông hay tài nguyên http(s) trong CSS và index.php', () => {
  const files = ['assets/app.css', 'index.php', ...pageCss()];
  for (const rel of files) {
    const t = read(rel);
    assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(t), rel + ' gọi CDN phông');
    assert.ok(!/url\(\s*["']?https?:\/\//.test(t), rel + ' có url() http(s)');
    assert.ok(!/(?:href|src)=["']https?:\/\//.test(t), rel + ' có href/src http(s)');
    assert.ok(!/@import\s+(?:url\()?["']?https?:/.test(t), rel + ' có @import http(s)');
  }
});

test('token giao diện sáng đúng giá trị đặc tả', () => {
  const want = { bg: '#F5F6F8', surface: '#FFFFFF', line: '#E3E6EB', ink: '#161B26', 'ink-2': '#586073', action: '#2563D9', ok: '#1A7A44', 'ok-bg': '#E7F4EC',
    warn: '#94580A', 'warn-bg': '#FBF1E1', bad: '#BE3428', 'bad-bg': '#FBEBE9', 'menu-bg': '#12161F', 'menu-ink': '#C8CEDA', 'menu-sel': '#262E3F',
    'log-bg': '#0F1420', 'log-ink': '#D6DBE8' };
  for (const [k, v] of Object.entries(want)) assert.equal(LIGHT[k], v, '--' + k);
  assert.match(CSS, /--radius:\s*12px/);
});

for (const [name, T] of [['sáng', LIGHT], ['tối', DARK]]) {
  test(`tương phản ≥ 4.5:1 cho mọi cặp chữ/nền, giao diện ${name}`, () => {
    for (const [fg, bg] of PAIRS) {
      assert.ok(T[fg] && T[bg], `thiếu token ${fg} hoặc ${bg}`);
      const r = ratio(T[fg], T[bg]);
      assert.ok(r >= 4.5, `--${fg} ${T[fg]} trên --${bg} ${T[bg]}: ${r.toFixed(2)}:1`);
    }
  });
}

test('hai khối giao diện tối khai báo cùng tên → cùng giá trị', () => {
  assert.deepEqual(DARK_MEDIA, DARK_FORCED);
  assert.ok(Object.keys(DARK_FORCED).length >= 20);
});

/* ---------- quy tắc CSS: chỉ dùng token, cỡ chữ, không ký tự làm biểu tượng ---------- */
const allCss = () => ['assets/app.css', ...pageCss()].map((rel) => [rel, read(rel)]);
/** Bỏ chú thích và các khối :root{…} (khối token, gồm cả khối trong @media tối) để chỉ còn quy tắc thành phần. */
const rules = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/:root[^{]*\{[^}]*\}/g, '');

test('không còn mã màu hex ngoài các khối token', () => {
  for (const [rel, css] of allCss()) {
    const hex = rules(css).match(/#[0-9a-fA-F]{3,8}\b(?![-\w])/g);
    assert.equal(hex, null, `${rel} có màu cứng ${hex}: dùng var(--token)`);
  }
});

test('cỡ chữ ≥ 13px (12px chỉ cho chữ đơn cách có var(--font-mono))', () => {
  for (const [rel, css] of allCss()) {
    for (const m of rules(css).matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      for (const f of m[2].matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
        const n = Number(f[1]);
        const mono = /var\(--font-mono\)/.test(m[2]);
        assert.ok(n >= 13 || (n === 12 && mono), `${rel}: font-size ${n}px trong "${m[1].trim()}"`);
      }
    }
  }
});

test('không dùng ký tự làm biểu tượng trong content: của CSS', () => {
  for (const [rel, css] of allCss()) {
    for (const m of rules(css).matchAll(/content:\s*(["'][^"']*["'])/g)) {
      assert.ok(!/[✓✔▲●✕✘▸▾▴▶]/.test(m[1]), `${rel}: content ${m[1]}`);
    }
  }
});

test('nút cao 40px, nút nhỏ / trong hàng bảng cao 36px', () => {
  const css = rules(read('assets/app.css'));
  const find = (selRe, px) => [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].some((m) => selRe.test(m[1]) && new RegExp(`(?:^|[;\\s])height:${px}px`).test(m[2]));
  assert.ok(find(/(^|,)\s*button,\s*\.btn\s*(,|$)/, 40), 'button,.btn phải height:40px');
  assert.ok(find(/button\.sm/, 36), 'button.sm phải height:36px');
  assert.ok(find(/td button/, 36), 'td button phải height:36px');
});

test('UI-10: không còn dữ liệu mẫu của bản mock-up trong mã nguồn dashboard', () => {
  const DENY = ['staging-02', 'build-03', 'shop-demo', 'old-blog', '38 lệnh', 'còn 8 phút', '64%', '1.94 GB'];
  const files = ['index.php', 'assets/app.css', ...pageCss(), ...readdirSync(new URL('assets/js/', DASH)).filter((f) => f.endsWith('.js')).map((f) => 'assets/js/' + f)];
  for (const rel of files) {
    const t = read(rel);
    for (const w of DENY) assert.ok(!t.includes(w), `${rel} chứa dữ liệu mẫu "${w}"`);
  }
});

/* ---------- sprite khớp với mã JS ---------- */
const jsFiles = () => readdirSync(new URL('assets/js/', DASH)).filter((f) => f.endsWith('.js')).map((f) => 'assets/js/' + f);

test('mỗi tên trong ICON_NAMES có đúng một <symbol id="i-…"> trong index.php, và ngược lại', () => {
  const src = read('assets/js/icons.js');
  const names = [...src.match(/ICON_NAMES\s*=\s*\[([\s\S]*?)\]/)[1].matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]);
  assert.ok(names.length >= 28, 'ICON_NAMES chỉ có ' + names.length);
  assert.equal(new Set(names).size, names.length, 'ICON_NAMES có tên trùng');
  const ids = [...read('index.php').matchAll(/<symbol id="i-([a-z0-9-]+)"/g)].map((m) => m[1]);
  for (const n of names) assert.equal(ids.filter((x) => x === n).length, 1, `sprite phải có đúng một symbol i-${n}`);
  for (const id of ids) assert.ok(names.includes(id), `symbol i-${id} không có trong ICON_NAMES`);
});

test('mọi icon(\'tên\') trong assets/js gọi một biểu tượng có trong sprite', () => {
  const ids = new Set([...read('index.php').matchAll(/<symbol id="i-([a-z0-9-]+)"/g)].map((m) => m[1]));
  let used = 0;
  for (const rel of jsFiles()) {
    for (const m of read(rel).matchAll(/\bicon\(\s*'([^']+)'/g)) {
      used++;
      assert.ok(ids.has(m[1]), `${rel}: icon('${m[1]}') không có trong sprite`);
    }
  }
  assert.ok(used >= 3, 'dự kiến core.js và manage.js gọi icon()');
});

test('không còn ký tự chữ làm mũi tên / biểu tượng trong JS giao diện', () => {
  for (const rel of jsFiles()) assert.ok(!/[▸▾▴▶]/.test(read(rel)), `${rel} còn mũi tên dạng chữ`);
  assert.ok(!/ℹ/.test(read('assets/js/core.js')), 'core.js còn ℹ');
});
