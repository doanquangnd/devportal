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
