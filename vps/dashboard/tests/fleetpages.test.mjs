/* UI-03 (huy hiệu Cảnh báo), UI-09 (trang Job), UI-10 (dữ liệu thật): trang Cảnh báo và Job của mọi server. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { alertsPage, alertTotal, jobsPage } = await import('../assets/js/fleetpages.js');
after(() => dom.dispose());

const NOW = 1_800_000_000;
const A = { id: 'A', name: 'srv-a', host: '10.0.0.1', port: 22 };
const B = { id: 'B', name: '<b>srv-b</b>', host: '10.0.0.2', port: 2222 };
const rec = (id, extra = {}) => ({ id, live: true, status: {}, apps: [], jobs: [], alerts: { ok: true, active: [], log: [] }, backups: null, err: {}, ...extra });

test('alertsPage: nhóm cảnh báo theo tên server (thoát), liên kết quy tắc tới Giám sát của server đó', () => {
  const st = { A: rec('A', { alerts: { ok: true, active: [{ text: 'RAM <thấp>', since: NOW - 120 }], log: [] } }), B: rec('B') };
  const html = alertsPage(st, [A, B]);
  assert.ok(html.includes('srv-a') && html.includes('RAM &lt;thấp&gt;'));
  assert.ok(!html.includes('<b>srv-b</b>') && html.includes('&lt;b&gt;srv-b&lt;/b&gt;'));
  assert.ok(html.indexOf('srv-a') < html.indexOf('RAM &lt;thấp&gt;') && html.indexOf('RAM &lt;thấp&gt;') < html.indexOf('&lt;b&gt;srv-b'));
  assert.ok(html.includes('href="#srv=A&amp;p=monitor"') && html.includes('href="#srv=B&amp;p=monitor"'));
  assert.ok(html.includes('1 cảnh báo'));
});

test('alertsPage: không cảnh báo nào → "Không có cảnh báo"', () => {
  const html = alertsPage({ A: rec('A') }, [A]);
  assert.ok(html.includes('Không có cảnh báo'));
  assert.ok(!html.includes('0 cảnh báo'));
});

test('alertsPage: 20 mục nhật ký mới nhất của mọi server, kèm tên server và loại (fire bad, remind warn, ok ok)', () => {
  const log = (n, base) => Array.from({ length: n }, (_, i) => ({ t: base - i, kind: ['fire', 'remind', 'ok'][i % 3], text: `sự kiện ${base}-${i}` }));
  const st = { A: rec('A', { alerts: { ok: true, active: [], log: log(15, 5000) } }), B: rec('B', { alerts: { ok: true, active: [], log: log(15, 9000) } }) };
  const html = alertsPage(st, [A, B]);
  assert.equal((html.match(/sự kiện \d+-\d+/g) || []).length, 20);
  assert.ok(html.includes('sự kiện 9000-0') && html.includes('sự kiện 9000-14'));
  assert.ok(html.includes('sự kiện 5000-4') && !html.includes('sự kiện 5000-5<'));
  assert.ok(html.indexOf('sự kiện 9000-0') < html.indexOf('sự kiện 5000-0'));
  assert.ok(html.includes('tag bad') && html.includes('tag warn') && html.includes('tag ok'));
  assert.ok(html.includes('&lt;b&gt;srv-b&lt;/b&gt;') && html.includes('srv-a'));
});

test('alertTotal cộng cảnh báo đang bật của mọi server có dữ liệu, kể cả server vừa mất kết nối còn số liệu cũ', () => {
  const act = (n) => ({ ok: true, active: Array.from({ length: n }, (_, i) => ({ text: 't' + i, since: NOW })), log: [] });
  const st = { A: rec('A', { alerts: act(2) }), B: rec('B', { live: false, alerts: act(3) }), C: { id: 'C', live: false, err: {} }, D: rec('D', { alerts: null }) };
  assert.equal(alertTotal(st), 5);
  assert.equal(alertTotal({}), 0);
});

test('server tải cảnh báo hoặc job lỗi vẫn hiện dòng lỗi thay vì biến mất', () => {
  const st = { A: rec('A', { alerts: null, jobs: null, err: { alerts: 'HTTP 500', jobs: 'hết giờ' } }), B: { id: 'B', live: false, status: null, error: 'ssh: timeout\nx', err: {} } };
  const a = alertsPage(st, [A, B]);
  assert.ok(a.includes('Không tải được cảnh báo: HTTP 500'));
  assert.ok(a.includes('Mất kết nối') && a.includes('ssh: timeout'));
  const j = jobsPage(st, [A, B], NOW);
  assert.ok(j.includes('Không tải được job của srv-a: hết giờ'));
  assert.ok(j.includes('Mất kết nối'));
});

test('jobsPage: job của mọi server mới nhất trước, đủ cột, Xem log mang data-srv và data-job, job đang chạy có thanh bar indet', () => {
  const st = {
    A: rec('A', { jobs: [{ id: 'a1', title: 'Cài PHP', state: 'done', start: NOW - 900, end: NOW - 800, code: 0 }, { id: 'a2', title: 'Deploy', state: 'failed', start: NOW - 300, end: NOW - 290, code: 2 }] }),
    B: rec('B', { jobs: [{ id: 'b1', title: 'Backup<x>', state: 'running', start: NOW - 65 }] }),
  };
  const html = jobsPage(st, [A, B], NOW);
  for (const h of ['Job', 'Server', 'Trạng thái', 'Bắt đầu', 'Thời lượng']) assert.ok(html.includes(`<th>${h}</th>`), h);
  assert.ok(html.indexOf('Backup&lt;x&gt;') < html.indexOf('Deploy') && html.indexOf('Deploy') < html.indexOf('Cài PHP'));
  assert.ok(!html.includes('Backup<x>'));
  assert.match(html, /<button[^>]*data-act="log"[^>]*data-srv="B"[^>]*data-job="b1"/);
  assert.match(html, /<button[^>]*data-act="log"[^>]*data-srv="A"[^>]*data-job="a2"/);
  assert.equal((html.match(/class="bar indet"/g) || []).length, 1);
  assert.ok(html.includes('đã chạy 1 phút 5 giây'));
  assert.ok(html.includes('1 phút 40 giây'));   // Cài PHP: 100 giây
  assert.ok(html.includes('mã 2'));
});

test('jobsPage: chưa có job → thông báo; không có nút bắt đầu deploy trên trang toàn bộ', () => {
  const html = jobsPage({ A: rec('A') }, [A], NOW);
  assert.ok(html.includes('Chưa có job nào.'));
  assert.ok(!/data-ov=|data-act="deploy"|Deploy<\/button>/.test(html));
});
