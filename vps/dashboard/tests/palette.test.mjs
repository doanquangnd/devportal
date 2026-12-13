/* UI-08: bảng lệnh Ctrl K. Chuẩn hoá bỏ dấu, dựng mục, xếp hạng, phím mũi tên, thoát HTML, và palette chỉ điều hướng. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { norm, buildItems, filterItems, nextIndex, optionHtml, isOpenKey, mergeApps } = await import('../assets/js/palette.js');
after(() => dom.dispose());

const TITLES = { overview: 'Tổng quan', servers: 'Máy chủ & kết nối', alerts: 'Cảnh báo', jobs: 'Job', apps: 'Website & app', monitor: 'Giám sát',
  services: 'Dịch vụ', install: 'Cài phần mềm', backup: 'Backup', security: 'Bảo mật & kiểm kê' };
const SERVERS = [{ id: 'a', name: 'lab-01', host: '10.0.0.1' }, { id: 'b', name: 'srv-2', host: '10.0.0.2' }];
const FLEET = { a: { apps: [{ name: 'mail' }] }, b: { apps: [{ name: 'shop' }] } };
const items = () => buildItems({ servers: SERVERS, cur: 'a', fleet: FLEET, titles: TITLES });
const labels = (xs) => xs.map((x) => x.label);

test('norm bỏ dấu tiếng Việt, hạ chữ thường, gộp khoảng trắng', () => {
  assert.equal(norm('Giám sát'), 'giam sat');
  assert.equal(norm('Đĩa'), 'dia');
  assert.equal(norm('  BẢO MẬT '), 'bao mat');
  assert.equal(norm('a   b'), 'a b');
  assert.equal(norm(null), '');
});

test('buildItems: trang toàn bộ, bảy trang của server đang chọn, mọi server, app mọi server, lệnh an toàn', () => {
  const its = items();
  const L = labels(its);
  for (const t of ['Tổng quan', 'Máy chủ & kết nối', 'Cảnh báo', 'Job']) assert.ok(L.includes(t), t);
  const pages = its.filter((x) => x.kind === 'page');
  assert.equal(pages.length, 4 + 7);
  for (const t of ['Website & app', 'Git & deploy', 'Giám sát', 'Dịch vụ', 'Cài phần mềm', 'Backup', 'Bảo mật & kiểm kê']) assert.ok(L.includes(t), t);
  assert.ok(pages.find((x) => x.label === 'Giám sát').href === '#srv=a&p=monitor');
  assert.deepEqual(its.filter((x) => x.kind === 'server').map((x) => x.label), ['lab-01', 'srv-2']);
  assert.equal(its.find((x) => x.kind === 'app' && x.label === 'mail').href, '#srv=a&p=app&app=mail');
  assert.equal(its.find((x) => x.kind === 'app' && x.label === 'shop').href, '#srv=b&p=app&app=shop');
  for (const t of ['Làm mới dữ liệu', 'Thêm server', 'Giao diện sáng', 'Giao diện tối', 'Giao diện theo hệ thống']) assert.ok(L.includes(t), t);
  assert.equal(its.find((x) => x.label === 'Thêm server').href, '#add');
});

test('buildItems: chưa chọn server thì chỉ có trang toàn bộ; Git & deploy dùng liên kết D-05 đã cho', () => {
  const none = buildItems({ servers: SERVERS, cur: null, fleet: FLEET, titles: TITLES });
  assert.equal(none.filter((x) => x.kind === 'page').length, 4);
  const git = buildItems({ servers: SERVERS, cur: 'a', fleet: FLEET, titles: TITLES, gitHref: '#srv=a&p=app&app=mail' });
  assert.equal(git.find((x) => x.label === 'Git & deploy').href, '#srv=a&p=app&app=mail');
});

test('filterItems: "giam" đặt Giám sát đầu tiên, không phân biệt dấu và hoa thường', () => {
  assert.equal(filterItems(items(), 'giam')[0].label, 'Giám sát');
  assert.equal(filterItems(items(), 'GIÁM')[0].label, 'Giám sát');
  assert.equal(filterItems(items(), 'bao mat')[0].label, 'Bảo mật & kiểm kê');
});

test('filterItems: khớp đầu nhãn xếp trên khớp đầu từ, trên khớp giữa chữ', () => {
  const mk = (label) => ({ label, hay: norm(label), group: 'Trang', icon: 'list' });
  const its = [mk('Hojob'), mk('Xem job'), mk('Job'), mk('Backup job')];
  assert.deepEqual(labels(filterItems(its, 'job')), ['Job', 'Xem job', 'Backup job', 'Hojob']);
});

test('filterItems: nhiều từ phải cùng có; tìm theo tên server hoặc host', () => {
  const r = filterItems(items(), 'lab backup');
  assert.deepEqual(labels(r), ['Backup']);
  assert.ok(labels(filterItems(items(), '10.0.0.2')).includes('srv-2'));
  assert.deepEqual(filterItems(items(), 'khong-co-gi-nhu-vay'), []);
});

test('filterItems: truy vấn rỗng trả trang trước, tối đa 30 mục', () => {
  const r = filterItems(items(), '');
  assert.equal(r[0].kind, 'page');
  assert.ok(r.length <= 30);
  const many = buildItems({ servers: SERVERS, cur: 'a', fleet: { a: { apps: Array.from({ length: 80 }, (_, i) => ({ name: 'app' + i })) } }, titles: TITLES });
  assert.equal(filterItems(many, '').length, 30);
  assert.equal(filterItems(many, 'app').length, 30);
});

test('nextIndex quay vòng, Home / End, danh sách rỗng', () => {
  assert.equal(nextIndex(0, 5, 'ArrowUp'), 4);
  assert.equal(nextIndex(4, 5, 'ArrowDown'), 0);
  assert.equal(nextIndex(2, 5, 'ArrowDown'), 3);
  assert.equal(nextIndex(3, 5, 'Home'), 0);
  assert.equal(nextIndex(1, 5, 'End'), 4);
  assert.equal(nextIndex(0, 0, 'ArrowDown'), -1);
});

test('optionHtml thoát nhãn, tên server và nhóm; không đưa href hay lệnh vào HTML', () => {
  const html = optionHtml({ label: '<b>x', group: '<i>g', meta: '"srv"', icon: 'globe', href: '#srv=a&p=app&app=x' }, 3, true);
  assert.ok(!html.includes('<b>x') && html.includes('&lt;b&gt;x'));
  assert.ok(!html.includes('<i>g') && html.includes('&lt;i&gt;g'));
  assert.ok(html.includes('&quot;srv&quot;'));
  assert.ok(html.includes('role="option"') && html.includes('id="pal-3"') && html.includes('aria-selected="true"'));
  assert.ok(!html.includes('#srv=a'));
});

test('app có tên chứa markup: nhãn thoát, href mã hoá bằng router', () => {
  const its = buildItems({ servers: SERVERS, cur: 'a', fleet: { a: { apps: [{ name: '<img src=x onerror=1>' }] } }, titles: TITLES });
  const app = its.find((x) => x.kind === 'app');
  assert.ok(!optionHtml(app, 0, false).includes('<img'));
  assert.ok(!app.href.includes('<') && app.href.startsWith('#srv=a&p=app&app='));
});

test('mergeApps gộp danh sách app mới của server đang chọn, không sửa bản gốc', () => {
  const fleet = { a: { apps: [{ name: 'mail' }] } };
  const m = mergeApps(fleet, 'a', { srv: 'a', apps: [{ name: 'mail' }, { name: 'blog' }] });
  assert.deepEqual(m.a.apps.map((x) => x.name), ['mail', 'blog']);
  assert.deepEqual(fleet.a.apps.map((x) => x.name), ['mail']);
  assert.equal(mergeApps(fleet, 'a', { srv: 'b', apps: [{ name: 'x' }] }), fleet);
  assert.deepEqual(mergeApps(undefined, 'a', null), {});
});

test('isOpenKey: Ctrl+K và Cmd+K, không phải K trơn hay Ctrl+Shift+K', () => {
  assert.ok(isOpenKey({ key: 'k', ctrlKey: true }));
  assert.ok(isOpenKey({ key: 'K', ctrlKey: true }));
  assert.ok(isOpenKey({ key: 'k', metaKey: true }));
  assert.ok(!isOpenKey({ key: 'k' }));
  assert.ok(!isOpenKey({ key: 'k', ctrlKey: true, shiftKey: true }));
  assert.ok(!isOpenKey({ key: 'j', ctrlKey: true }));
});

test('palette.js chỉ điều hướng: không gửi request ghi, không import post / startJob / followJob', () => {
  const src = readFileSync(new URL('../assets/js/palette.js', import.meta.url), 'utf8');
  assert.ok(!/post\(/.test(src), 'palette.js gọi post(');
  assert.ok(!/\b(startJob|followJob|deployDialog|fetch)\b/.test(src));
  assert.ok(!/\bpost\b/.test(src.match(/import[^;]*core\.js'/)[0]), 'palette.js import post');
});
