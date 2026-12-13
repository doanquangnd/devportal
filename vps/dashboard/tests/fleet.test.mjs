/* UI-03: bộ nạp dữ liệu nhiều server (fleet.js) và thẻ server của Tổng quan (overview.js serverCard). */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { createLimiter, loadFleet, fleetState, barLevel, barSvg } = await import('../assets/js/fleet.js');
const { serverCard } = await import('../assets/js/overview.js');
after(() => dom.dispose());

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const servers = (n) => Array.from({ length: n }, (_, i) => ({ id: 's' + i, name: 'srv' + i, host: '10.0.0.' + i, port: 22 }));
const okStatus = (extra = {}) => ({ ok: true, live: true, time: 1_800_000_000, _ms: 21, version: '0.10.0', types: ['static', 'python'], features: ['calls'],
  cpu: { pct: 12 }, mem: { used: 700, total: 1000 }, disks: [{ mount: '/', used: 30, total: 100 }], ...extra });
const kindOf = (req) => dom.kindOf(req);
const reply = (req, extra = {}) => ({
  status: okStatus(extra), apps: { ok: true, apps: [{ name: 'a' }] }, alerts: { ok: true, active: [], log: [] },
  jobs: { ok: true, jobs: [] }, backups: { ok: true, apps: {}, schedule: 'active' },
}[kindOf(req)] ?? { ok: true });

test('createLimiter(3): 7 việc chờ, tối đa 3 chạy cùng lúc và cả 7 xong', async () => {
  const limit = createLimiter(3);
  let now = 0, max = 0;
  const done = await Promise.all(Array.from({ length: 7 }, (_, i) => limit(async () => {
    max = Math.max(max, ++now);
    await wait(4);
    now--;
    return i;
  })));
  assert.deepEqual(done, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(max, 3);
});

test('loadFleet 5 server: status của mọi server trước apps/alerts/jobs/backups, không quá 3 request cùng lúc', async () => {
  dom.requests.length = 0;
  let now = 0, max = 0;
  dom.onFetch(async (req) => {
    max = Math.max(max, ++now);
    await wait(3);
    now--;
    return reply(req);
  });
  await loadFleet(servers(5));
  assert.ok(max <= 3, 'có ' + max + ' request cùng lúc');
  const kinds = dom.requests.map(kindOf);
  assert.equal(kinds.length, 5 * 5);
  const lastStatus = kinds.lastIndexOf('status');
  const firstOther = kinds.findIndex((k) => k !== 'status');
  assert.ok(lastStatus < firstOther, 'status phải xong việc xếp hàng trước: ' + kinds.join(','));
  const st = fleetState();
  assert.equal(Object.keys(st).length, 5);
  assert.equal(st.s3.live, true);
  assert.equal(st.s3.apps.length, 1);
  assert.deepEqual(st.s3.jobs, []);
  assert.equal(st.s3.backups.schedule, 'active');
});

test('server có status {ok:false, conn:false, cached} không bị hỏi thêm, live false và status là bản lưu', async () => {
  dom.requests.length = 0;
  const cached = okStatus({ time: 1_799_999_000 });
  dom.onFetch((req) => (dom.serverOf(req) === 's1' ? { ok: false, error: 'timeout', conn: false, cached } : reply(req)));
  await loadFleet(servers(3));
  const s1 = fleetState().s1;
  assert.equal(s1.live, false);
  assert.equal(s1.status, cached);
  assert.equal(s1.error, 'timeout');
  assert.deepEqual(dom.requests.filter((r) => dom.serverOf(r) === 's1').map(kindOf), ['status']);
  assert.equal(dom.requests.filter((r) => dom.serverOf(r) === 's0').length, 5);
});

test('lần nạp cũ chưa xong mà bắt đầu lần mới: kết quả muộn của lần cũ không đổi fleetState()', async () => {
  let ver = 'old';
  let open;
  const gate = new Promise((r) => { open = r; });
  dom.onFetch(async (req) => {
    const v = ver;
    await gate;
    return reply(req, { ver: v });
  });
  const first = loadFleet(servers(2));
  await wait(10);
  ver = 'new';
  const second = loadFleet(servers(2));
  open();
  await Promise.all([first, second]);
  const st = fleetState();
  assert.equal(st.s0.status.ver, 'new');
  assert.equal(st.s1.status.ver, 'new');
});

test('barLevel: dưới 70 xanh, từ 70 cam, từ 85 đỏ', () => {
  assert.equal(barLevel(69.9), '');
  assert.equal(barLevel(70), 'warn');
  assert.equal(barLevel(84.9), 'warn');
  assert.equal(barLevel(85), 'bad');
});

test('barSvg: rect fill có width, class và aria-label đúng, không dùng thuộc tính style, kẹp về 100', () => {
  const s = barSvg(73, 'RAM');
  assert.match(s, /<rect class="fill warn"[^>]*width="73"/);
  assert.ok(s.includes('aria-label="RAM 73%"'));
  assert.ok(!/style=/.test(s));
  assert.match(barSvg(140), /class="fill bad"[^>]*width="100"/);
  assert.match(barSvg(-5), /class="fill"[^>]*width="0"/);
});

test('serverCard: thoát tên, hiện độ trễ và ba thanh CPU/RAM/Đĩa', () => {
  const srv = { id: 'a', name: '<img src=x onerror=1>', host: 'h', port: 22 };
  const html = serverCard(srv, { id: 'a', live: true, status: okStatus(), apps: [{}, {}] });
  assert.ok(!html.includes('<img'), 'tên chưa được thoát');
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('21 ms'));
  assert.ok(html.includes('Kết nối'));
  assert.equal((html.match(/class="bar"/g) || []).length, 3);
  assert.ok(html.includes('aria-label="RAM 70%"'));
  assert.match(html, /class="fill warn"[^>]*width="70"/);
  assert.ok(html.includes('2 app'));
  assert.ok(!html.includes('class="ov-card dim"'));
});

test('serverCard: server mất kết nối mờ, giữ số liệu lưu, ghi "lần cuối", không có độ trễ', () => {
  const srv = { id: 'a', name: 'a', host: 'h', port: 22 };
  const html = serverCard(srv, { id: 'a', live: false, status: okStatus({ _ms: 77, time: Math.floor(Date.now() / 1000) - 7200 }) });
  assert.ok(html.includes('ov-card dim'));
  assert.ok(html.includes('Mất kết nối'));
  assert.ok(html.includes('lần cuối'));
  assert.ok(!html.includes('77 ms'));
  assert.ok(html.includes('aria-label="CPU 12%"'));
});

test('serverCard: agent cũ hơn AGENT_MIN có nhãn "cũ"', () => {
  const srv = { id: 'a', name: 'a', host: 'h', port: 22 };
  const old = serverCard(srv, { id: 'a', live: true, status: okStatus({ version: '0.8.0' }) });
  const cur = serverCard(srv, { id: 'a', live: true, status: okStatus() });
  assert.ok(old.includes('cũ'));
  assert.ok(!cur.includes('>cũ<'));
});
