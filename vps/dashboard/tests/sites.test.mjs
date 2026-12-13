/* UI-05, MON-01 (phía dashboard), D-04: trang Website & app — thanh RAM theo thành phần, bảng app, bộ lọc, site chưa quản lý. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const S = await import('../assets/js/sites.js');
const { appState, initApps, loadApps, newAppTemplate, withPrefill } = await import('../assets/js/apps.js');
after(() => dom.dispose());

const RAM = { total: 2000, used: 1200, available: 800, cache: 500, free: 300, system: 510, mysql: 300, nginx: 50, phpfpm: 100, other: 40, apps: { demo: 200 }, approx: [] };
const deps = { href: (sub, name) => `#p=${sub}&app=${name}`, appState };
const app = (o = {}) => ({ name: 'demo', domain: 'demo.test', type: 'python', active: 'rel1', state: 'active', ssl: true, ssl_days: 40, memory: 150 * 1048576,
  release: { sha: 'abcdef0123456', subject: 'x' }, ...o });

test('ramSegments: thứ tự thành phần, bỏ đoạn bằng 0, độ rộng theo phần trăm tổng', () => {
  const r = S.ramSegments({ ram: { ...RAM, apps: { demo: 200, idle: 0 }, mysql: null } });
  assert.deepEqual(r.segments.map((s) => s.label), ['Hệ thống', 'nginx + PHP-FPM', 'demo', 'Dịch vụ khác', 'Cache hệ điều hành']);
  const full = S.ramSegments({ ram: RAM });
  assert.deepEqual(full.segments.map((s) => [s.label, s.bytes]), [['Hệ thống', 510], ['MySQL', 300], ['nginx + PHP-FPM', 150], ['demo', 200], ['Dịch vụ khác', 40], ['Cache hệ điều hành', 500]]);
  assert.deepEqual(full.segments.map((s) => s.pct), [25.5, 15, 7.5, 10, 2, 25]);
  assert.deepEqual(full.header, { used: 1200, available: 800, total: 2000 });
  assert.equal(full.fallback, false);
  assert.ok(!full.segments.some((s) => s.bytes === 0));
});

test('ramSegments: thành phần trong ram.approx có cờ approx, các đoạn không tràn quá 100%', () => {
  const r = S.ramSegments({ ram: { ...RAM, approx: ['nginx.service', 'app-demo.slice'] } });
  const by = Object.fromEntries(r.segments.map((s) => [s.label, s.approx]));
  assert.equal(by['nginx + PHP-FPM'], true);
  assert.equal(by.demo, true);
  assert.equal(by['MySQL'], false);
  const over = S.ramSegments({ ram: { ...RAM, system: 1800 } });
  assert.ok(over.segments.reduce((n, s) => n + s.pct, 0) <= 100.01);
  assert.ok(S.ramCard({ ram: { ...RAM, approx: ['nginx.service'] } }).includes('≈'));
});

test('ramSegments: agent 0.9.0 (không có ram) lùi về đã dùng / cache / còn trống kèm gợi ý cập nhật', () => {
  const st = { version: '0.9.0', mem: { total: 2000, used: 900, available: 1100, cached: 400 } };
  const r = S.ramSegments(st);
  assert.equal(r.fallback, true);
  assert.deepEqual(r.segments.map((s) => [s.label, s.bytes]), [['Đã dùng', 900], ['Cache hệ điều hành', 400], ['Còn trống', 700]]);
  assert.ok(S.ramCard(st).includes('Cập nhật agent'));
  assert.equal(S.ramSegments(null).empty, true);
});

test('stackSvg: một rect mỗi đoạn, x tăng dần, tổng độ rộng ≤ 100, không thuộc tính style', () => {
  const svg = S.stackSvg(S.ramSegments({ ram: RAM }).segments);
  const rects = [...svg.matchAll(/<rect [^>]*>/g)].map((m) => m[0]);
  assert.equal(rects.length, 6);
  const xs = rects.map((r) => +r.match(/ x="([\d.]+)"/)[1]);
  const ws = rects.map((r) => +r.match(/ width="([\d.]+)"/)[1]);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
  assert.equal(new Set(xs).size, xs.length);
  assert.ok(ws.reduce((a, b) => a + b, 0) <= 100.01);
  assert.ok(!/style=/.test(svg));
  assert.match(svg, /<svg class="ram-bar" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label=/);
});

test('appRows: mỗi app một dòng, escape tên và domain, ô SSL theo số ngày còn lại, sha ngắn', () => {
  const html = S.appRows([app({ name: 'a<b>', domain: '"x".test', ssl_days: 10 }), app({ name: 'ok', ssl_days: 40 }),
    app({ name: 'nossl', ssl: false, ssl_days: null }), app({ name: 'plain', ssl_days: undefined })], { type: 'all', q: '' }, deps);
  assert.equal((html.match(/<tr>/g) || []).length, 4);
  assert.ok(!html.includes('a<b>') && html.includes('a&lt;b&gt;'));
  assert.ok(!html.includes('"x".test') && html.includes('&quot;x&quot;.test'));
  assert.match(html, /class="tag warn"[^>]*>.*?còn 10 ngày/);
  assert.match(html, /class="tag ok"[^>]*>.*?còn 40 ngày/);
  assert.match(html, /class="tag warn"[^>]*>.*?chưa SSL/);
  assert.match(html, /class="tag ok"[^>]*>.*?có SSL/);
  assert.ok(html.includes('<span class="mono">abcdef0</span>') && !html.includes('abcdef01'));
  assert.ok(html.includes('data-a="deploy" data-app="ok"'));
});

test('D-04: app Python đang chạy có Tắt tiến trình trong menu, app tắt có Bật, app tĩnh không có; không có công tắc', () => {
  const on = S.appRows([app()], { type: 'all', q: '' }, deps);
  assert.ok(on.includes('data-a="stop"') && !on.includes('data-a="start"'));
  assert.ok(on.includes('class="menu rowmenu"') && on.includes('data-a="logs"'));
  const off = S.appRows([app({ state: 'inactive' })], { type: 'all', q: '' }, deps);
  assert.ok(off.includes('data-a="start"') && !off.includes('data-a="stop"'));
  const st = S.appRows([app({ type: 'static', state: 'static' })], { type: 'all', q: '' }, deps);
  assert.ok(!st.includes('data-a="stop"') && !st.includes('data-a="start"'));
  assert.ok(!on.includes('role="switch"') && !st.includes('role="switch"'));
});

test('loadApps: yêu cầu apps của server đang chọn đúng một lần, vẫn phát vps:apps và vẽ RAM + bảng', async () => {
  dom.requests.length = 0;
  dom.onFetch((req) => {
    const k = dom.kindOf(req);
    if (k === 'apps') return { ok: true, apps: [app()] };
    if (k === 'inventory') return { ok: true, nginx: { ok: true, sites: [] } };
    return { ok: true };
  });
  initApps({ cur: () => 'srv-x', href: () => '#', status: () => ({ version: '0.10.0', ram: RAM }) });
  let seen = null;
  document.addEventListener('vps:apps', (e) => { seen = e.detail; }, { once: true });
  await loadApps();
  const reqs = dom.requests.filter((r) => dom.kindOf(r) === 'apps');
  assert.equal(reqs.length, 1);
  assert.equal(dom.serverOf(reqs[0]), 'srv-x');
  assert.equal(seen.length, 1);
});

test('typeFilters: chỉ loại agent báo; agent không báo python thì không có nút Python', () => {
  assert.deepEqual(S.typeFilters({ version: '0.10.0', types: ['static'] }).map((f) => f.label), ['Tất cả', 'Tĩnh', 'Chưa quản lý']);
  assert.deepEqual(S.typeFilters({ version: '0.10.0', types: ['static', 'python'] }).map((f) => f.key), ['all', 'static', 'python', 'unmanaged']);
  assert.deepEqual(S.typeFilters({ version: '0.10.0', types: [] }).map((f) => f.key), ['all', 'unmanaged']);
});

test('lọc: python khớp cả app static+python; q khớp tên hoặc domain không phân biệt hoa thường', () => {
  const list = [app({ name: 'mail', domain: 'mail.vn' }), app({ name: 'web', domain: 'Shop.vn', type: 'static' }), app({ name: 'both', domain: 'b.vn', type: 'static+python' })];
  const names = (f) => S.appRows(list, f, deps).match(/class="row-title"[^>]*>([^<]+)</g).map((m) => m.replace(/.*>/, '').replace('<', ''));
  assert.deepEqual(names({ type: 'python', q: '' }), ['mail', 'both']);
  assert.deepEqual(names({ type: 'all', q: 'MAIL' }), ['mail']);
  assert.deepEqual(names({ type: 'all', q: 'shop' }), ['web']);
  assert.equal(S.appRows(list, { type: 'unmanaged', q: '' }, deps), '');
});

const site = (o) => ({ file: '/etc/nginx/sites-enabled/x', server_name: ['x.vn'], enabled: true, ssl: false, root: null, proxy_pass: [], fastcgi_pass: [], ...o });

test('unmanagedSites: bỏ site đã có app, khối mặc định không tên, trùng file; kind theo proxy / php / static', () => {
  const inv = { nginx: { ok: true, sites: [
    site({ file: '/e/a', server_name: ['a.vn', 'www.a.vn'], proxy_pass: ['http://127.0.0.1:8000'] }),
    site({ file: '/e/a', server_name: ['a.vn'] }),
    site({ file: '/e/b', server_name: ['b.vn'], fastcgi_pass: ['unix:/run/php.sock'], root: '/var/www' }),
    site({ file: '/e/c', server_name: ['c.vn'], root: '/var/www/c' }),
    site({ file: '/e/d', server_name: ['d.vn'] }),
    site({ file: '/e/def', server_name: ['_'] }), site({ file: '/e/none', server_name: [] }),
    site({ file: '/e/off', server_name: ['off.vn'], enabled: false }),
    site({ file: '/e/own', server_name: ['demo.test'] }),
    site({ file: '/e/alias', server_name: ['al.test', 'www.demo2.test'] }),
  ] } };
  const out = S.unmanagedSites(inv, [{ domain: 'demo.test' }, { domain: 'demo2.test', aliases: ['www.demo2.test'] }]);
  assert.deepEqual(out.map((s) => [s.domain, s.kind]), [['a.vn', 'proxy'], ['b.vn', 'php'], ['c.vn', 'static'], ['d.vn', 'other']]);
  assert.deepEqual(out[0].aliases, ['www.a.vn']);
  assert.deepEqual(S.unmanagedSites({ nginx: { ok: false } }, []), []);
});

test('khối chưa quản lý: class unmanaged, nút Nhận quản lý có data-file và data-domain đã escape', () => {
  const html = S.unmanagedBlock([{ domain: 'a"><b.vn', aliases: ['w.vn'], file: '/e/"x"', kind: 'proxy', ssl: false }]);
  assert.ok(html.includes('class="unmanaged"') && html.includes('Nhận quản lý'));
  assert.ok(html.includes('data-file="/e/&quot;x&quot;"') && html.includes('data-domain="a&quot;&gt;&lt;b.vn"'));
  assert.ok(!html.includes('<b.vn'));
});

test('adoptPrefill: chỉ domain, aliases và adopt.vhost', () => {
  assert.deepEqual(S.adoptPrefill({ domain: 'a.vn', aliases: ['www.a.vn'], file: '/etc/nginx/sites-enabled/a' }),
    { domain: 'a.vn', aliases: ['www.a.vn'], adopt: { vhost: '/etc/nginx/sites-enabled/a' } });
});

test('withPrefill: điền domain, aliases, adopt.vhost vào mẫu app mới, không đụng trường khác; không prefill thì giữ nguyên', () => {
  const tpl = newAppTemplate(['static', 'python']);
  const out = withPrefill(tpl, S.adoptPrefill({ domain: 'a.vn', aliases: ['www.a.vn'], file: '/etc/nginx/sites-enabled/a' }));
  assert.equal(out.domain, 'a.vn');
  assert.deepEqual(out.aliases, ['www.a.vn']);
  assert.deepEqual(out.adopt, { vhost: '/etc/nginx/sites-enabled/a' });
  assert.equal(out.repo, tpl.repo);
  assert.equal(tpl.domain, 'demo.example.com', 'mẫu gốc không bị sửa');
  assert.equal(withPrefill(tpl, null), tpl);
});

test('không cứng Laravel / loại agent không báo trong bộ lọc; nút đầu trang có Tạo app và Nhận app đang chạy', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../assets/js/sites.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('Laravel'));
  assert.ok(src.includes('Nhận app đang chạy') && src.includes('Tạo app'));
});
