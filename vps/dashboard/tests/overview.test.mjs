/* UI-03 / D-07: "Cần chú ý" của mọi server, mỗi hành động tác động đúng server của dòng, việc gần đây và mô tả đầu trang. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { attention, fleetAttention, attnRow, onAttnAction, recentJobs, overviewDesc, appsAll } = await import('../assets/js/overview.js');
const { fleetState } = await import('../assets/js/fleet.js');
after(() => dom.dispose());

const NOW = 1_800_000_000;
const A = { id: 'A', name: 'srv-a', host: '10.0.0.1', port: 22 };
const B = { id: 'B', name: 'srv-b', host: '10.0.0.2', port: 22 };
const status = (extra = {}) => ({ ok: true, time: NOW - 30, version: '0.10.0', types: ['static'], features: [], services: [],
  mem: { used: 300, total: 1000, available: 700, swap_total: 1000 }, disks: [{ mount: '/', used: 30, total: 100, free: 70 }],
  security: { ssh_password: false, ufw: 'active', security_updates: 0, reboot_required: false }, ...extra });
const live = (extra = {}) => ({ id: 'A', live: true, status: status(), apps: [], alerts: { ok: true, active: [], log: [] }, jobs: [], backups: null, err: {}, ...extra });

test('attention thuần hàm: máy khoẻ không có mục nào; chưa có status thì chưa kết luận', () => {
  assert.deepEqual(attention(live(), A, NOW), []);
  assert.deepEqual(attention({ id: 'A', err: {} }, A, NOW), []);
  assert.deepEqual(attention(undefined, A, NOW), []);
});

test('server mất kết nối: một mục bad "Mất kết nối" với hành động retry', () => {
  const items = attention({ id: 'A', live: false, status: status(), error: 'ssh: timeout\nchi tiết', err: {} }, A, NOW);
  assert.equal(items.length, 1);
  assert.equal(items[0].level, 'bad');
  assert.equal(items[0].title, 'Mất kết nối');
  assert.equal(items[0].action.act, 'retry');
  assert.equal(items[0].text, 'ssh: timeout');
  assert.equal(items[0].srv, 'A');
});

test('app có ssl_days 10 → mục warn với hành động renew mang tên app; agent cũ → mục info', () => {
  const rec = live({ status: status({ version: '0.8.0' }), apps: [{ name: 'shop', domain: 'shop.test', active: true, ssl: true, ssl_days: 10, state: 'active' }] });
  const items = attention(rec, A, NOW);
  const ssl = items.find((i) => i.action.act === 'renew');
  assert.equal(ssl.level, 'warn');
  assert.equal(ssl.action.app, 'shop');
  assert.ok(ssl.title.includes('10'));
  const old = items.find((i) => i.level === 'info');
  assert.ok(old && old.title === 'Agent cũ');
  // ssl_days không có (agent 0.9.0) thì không bịa
  assert.ok(!attention(live({ apps: [{ name: 'x', domain: 'x', active: true, ssl: true, state: 'active' }] }), A, NOW).some((i) => i.action.act === 'renew'));
});

test('các kiểm tra cũ vẫn còn: cảnh báo đang bật, app chết, chưa SSL, restart nhiều, dịch vụ lỗi, RAM, đĩa, bảo mật, job lỗi, backup', () => {
  const rec = live({
    status: status({
      services: [{ unit: 'nginx.service', active: 'failed', sub: 'failed', enabled: 'enabled', desc: 'web' }],
      mem: { used: 950, total: 1000, available: 50, swap_total: 0 }, disks: [{ mount: '/', used: 90, total: 100, free: 10 }],
      security: { ssh_password: true, ufw: 'inactive', security_updates: 2, updates: 5, reboot_required: true } }),
    alerts: { ok: true, active: [{ text: 'RAM thấp', since: NOW - 600 }] },
    apps: [{ name: 'a', domain: 'a.t', active: true, ssl: false, state: 'failed', restarts: 4 }],
    jobs: [{ id: 'j1', title: 'Deploy a', state: 'failed', start: NOW - 3600 }],
    backups: { ok: true, schedule: 'inactive', apps: { a: { databases: [{ exists: false }], backups: [] } } },
  });
  const titles = attention(rec, A, NOW).map((i) => i.title).join('|');
  for (const want of ['RAM thấp', 'App a lỗi', 'App a chưa có SSL', 'tự khởi động lại 4 lần', 'Dịch vụ nginx', 'RAM gần hết', 'Ổ đĩa / đã dùng 90%',
    'SSH đang cho đăng nhập bằng mật khẩu', 'ufw đang tắt', 'Chưa có swap', '2 bản cập nhật bảo mật', 'khởi động lại máy', 'Job lỗi: Deploy a',
    'Chưa bật lịch backup', 'chưa có bản backup nào', 'chưa được tạo']) assert.ok(titles.includes(want), 'thiếu: ' + want + ' trong ' + titles);
});

test('job lỗi đã có lần chạy sau đó xong thì không báo', () => {
  const rec = live({ jobs: [{ id: 'j2', title: 'Deploy a (git)', state: 'done', start: NOW - 100 }, { id: 'j1', title: 'Deploy a', state: 'failed', start: NOW - 3600 }] });
  assert.ok(!attention(rec, A, NOW).some((i) => i.title.startsWith('Job lỗi')));
});

test('fleetAttention gộp mọi server, sắp Lỗi, Cảnh báo, Thông tin rồi mới nhất trước', () => {
  const st = {
    A: live({ status: status({ version: '0.8.0' }), alerts: { ok: true, active: [{ text: 'cũ', since: NOW - 5000 }] }, jobs: [{ id: 'j', title: 'Cài', state: 'failed', start: NOW - 100 }] }),
    B: { id: 'B', live: false, status: null, error: 'x', err: {} },
  };
  const items = fleetAttention(st, [A, B], NOW);
  assert.deepEqual(items.map((i) => i.level), ['bad', 'bad', 'warn', 'info']);
  assert.equal(items[0].srv, 'B');          // Mất kết nối có t = now, mới hơn cảnh báo từ NOW-5000
  assert.equal(items[1].title, 'cũ');
  assert.ok(items.some((i) => i.srv === 'A') && items.some((i) => i.srv === 'B'));
});

test('mọi hành động trên dòng mang data-srv của đúng server, tên bị thoát', () => {
  const rec = live({ id: 'A"x', alerts: { ok: true, active: [{ text: '<b>x</b>', since: NOW - 60 }] },
    apps: [{ name: 'a<i>', domain: 'd', active: true, ssl: true, ssl_days: 5, state: 'active' }], jobs: [{ id: 'j<', title: 'T<', state: 'failed', start: NOW - 60 }] });
  const srv = { id: 'A"x', name: '<img>', host: 'h', port: 22 };
  const rows = attention(rec, srv, NOW).map(attnRow);
  assert.ok(rows.length >= 3);
  for (const html of rows) {
    assert.ok(html.includes('data-srv="A&quot;x"'), html);
    assert.ok(!html.includes('<img>') && !html.includes('<b>x</b>'));
  }
  const dead = attnRow(attention({ id: 'A', live: false, status: null, error: 'e', err: {} }, A, NOW)[0]);
  assert.ok(dead.includes('data-act="retry"') && dead.includes('data-srv="A"'));
});

test('onAttnAction retry: POST server-test tới server của dòng dù đang chọn server khác', async () => {
  const posts = [];
  const reloaded = [];
  await onAttnAction({ act: 'retry', srv: 'A' }, { post: async (act, body) => { posts.push([act, body]); return { ok: true, out: 'ok' }; }, reload: async (id) => { reloaded.push(id); } });
  assert.deepEqual(posts, [['server-test', { id: 'A' }]]);
  assert.deepEqual(reloaded, ['A']);
});

test('onAttnAction renew: hỏi xác nhận rồi POST job app-ssl cho đúng server, theo dõi job trên server đó', async () => {
  const posts = [], followed = [];
  const io = { ask: async () => true, post: async (act, body) => { posts.push([act, body]); return { ok: true, job: 'j9', title: 'App x: SSL' }; }, followJob: (...a) => followed.push(a) };
  await onAttnAction({ act: 'renew', srv: 'A', app: 'x' }, io);
  assert.deepEqual(posts, [['job', { id: 'A', kind: 'app-ssl', params: ['x'] }]]);
  assert.deepEqual(followed, [['j9', 'App x: SSL', true, 'A']]);
  // không đồng ý thì không gửi gì
  posts.length = 0;
  await onAttnAction({ act: 'renew', srv: 'A', app: 'x' }, { ...io, ask: async () => false });
  assert.equal(posts.length, 0);
});

test('onAttnAction log: followJob(job, title, true, srv) với srv của nút; thiếu data-srv thì không làm gì', async () => {
  const followed = [];
  await onAttnAction({ act: 'log', srv: 'B', job: 'j1', title: 'Deploy' }, { followJob: (...a) => followed.push(a) });
  assert.deepEqual(followed, [['j1', 'Deploy', true, 'B']]);
  await onAttnAction({ act: 'log', job: 'j1', title: 'Deploy' }, { followJob: (...a) => followed.push(a) });
  assert.equal(followed.length, 1);
});

test('recentJobs: mới nhất trước, tối đa 8, job đang chạy có thanh "bar indet" và thời gian đã chạy, job lỗi có Xem log kèm data-srv', () => {
  const jobs = (srvId, base) => Array.from({ length: 6 }, (_, i) => ({ id: `${srvId}${i}`, title: `Việc ${srvId}${i}`, state: 'done', start: base - i * 10, end: base - i * 10 + 65 }));
  const st = { A: live({ jobs: jobs('a', NOW - 1000) }), B: live({ id: 'B', jobs: [
    { id: 'run', title: 'Đang cài', state: 'running', start: NOW - 125 },
    { id: 'bad', title: 'Lỗi<x>', state: 'failed', start: NOW - 200 },
    ...jobs('b', NOW - 2000)] }) };
  const html = recentJobs(st, [A, B], NOW);
  assert.equal((html.match(/<li class="ov-job"/g) || []).length, 8);
  assert.ok(html.indexOf('Đang cài') < html.indexOf('Việc a0'));
  assert.ok(html.includes('class="bar indet"'));
  assert.ok(html.includes('đã chạy 2 phút 5 giây'));
  assert.ok(html.includes('trong 1 phút 5 giây'));
  assert.match(html, /<button[^>]*data-act="log"[^>]*data-srv="B"[^>]*data-job="bad"/);
  assert.ok(!html.includes('Lỗi<x>'));
  assert.ok(html.includes('systemd-run'));
});

test('job xong không có end (agent 0.9.0): không hiện thời lượng', () => {
  const html = recentJobs({ A: live({ jobs: [{ id: 'd', title: 'Xong', state: 'done', start: NOW - 500 }] }) }, [A], NOW);
  assert.ok(!html.includes('trong '));
});

test('overviewDesc: "3 server · 7 app · 1 server mất kết nối", bỏ phần cuối khi mọi server kết nối', () => {
  const C = { id: 'C', name: 'c', host: 'h', port: 22 };
  const apps = (n) => Array.from({ length: n }, (_, i) => ({ name: 'a' + i }));
  const st = { A: live({ apps: apps(4) }), B: live({ id: 'B', apps: apps(3) }), C: { id: 'C', live: false, status: null, err: {} } };
  assert.equal(overviewDesc(st, [A, B, C]), '3 server · 7 app · 1 server mất kết nối');
  assert.equal(overviewDesc({ A: st.A, B: st.B }, [A, B]), '2 server · 7 app');
});

test('appsAll: App · Server · Trạng thái · RAM, tên app thoát và liên kết tới trang app của đúng server', () => {
  const st = { A: live({ apps: [{ name: 'x<y>', domain: 'x.t', active: true, state: 'active', memory: 2048 }] }) };
  const html = appsAll(st, [A], 'B');
  assert.ok(html.includes('x&lt;y&gt;') && !html.includes('x<y>'));
  assert.match(html, /href="#srv=A&amp;p=app&amp;app=x%3Cy%3E"/);
  assert.ok(html.includes('srv-a'));
  assert.ok(html.includes('2 KB'));
  assert.ok(html.includes('srv=B'), 'Xem tất cả trỏ tới server đang chọn');
});

test('fleetState rỗng khi chưa nạp: không văng lỗi khi vẽ', () => {
  assert.deepEqual(fleetState(), {});
  assert.equal(overviewDesc({}, [A]), '1 server · 0 app');
});
