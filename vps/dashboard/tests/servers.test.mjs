/* UI-04, AGLOG-01 (phía dashboard), UI-10: trang Máy chủ & kết nối — nhật ký gọi agent, allowlist, hạ cấp trên agent 0.9.0. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const S = await import('../assets/js/servers.js');
after(() => dom.dispose());

const CALLS = [
  { t: 1700000000, cmd: 'svc', args: ['restart', '<script>'], res: 'ok', why: null },
  { t: 1700000001, cmd: 'nope', args: [], res: 'refused', why: 'lệnh không hợp lệ' },
  { t: 1700000002, cmd: 'app-get', args: ['x'], res: 'error', why: 'không có app' },
];
const CMDS = {
  ok: true, count: 36, jobs_count: 40,
  commands: [{ name: 'status', group: 'read', desc: 'trạng thái' }, { name: 'svc', group: 'service', desc: 'dịch vụ' }, { name: 'app-save', group: 'app', desc: 'lưu app' }, { name: 'job-start', group: 'job', desc: 'job' }],
  jobs: [{ name: 'php-install', title: 'Cài PHP' }, { name: 'redis-install', title: 'Cài Redis' }],
};
const FEATURES = ['calls', 'commands'];

/** Ctx giả cho loadCards: server 'a' đang chọn, và bộ io ghi lại HTML từng thẻ. */
const ctxFor = (id = 'a') => ({ cur: () => id, servers: () => [{ id: 'a', host: 'h.test' }, { id: 'b', host: 'b.test' }], installer: () => '/x/install-remote.sh' });
function ioFor() {
  const out = { calls: null, allow: null, log: [] };
  return { out, io: { get: (part, qs) => (globalThis.fetch(`?part=${part}${qs}`).then((r) => r.json())), put: (card, html) => { out[card] = html; out.log.push([card, html]); } } };
}
const kinds = () => dom.requests.map((r) => dom.kindOf(r));
const reset = () => { dom.requests.length = 0; };

test('callLines: ba dòng với nhãn OK / TỪ CHỐI / LỖI, escape lệnh và đối số, lý do chỉ dưới dòng từ chối và lỗi', () => {
  const h = S.callLines(CALLS);
  assert.equal([...h.matchAll(/class="call-line"/g)].length, 3);
  for (const label of ['>OK<', '>TỪ CHỐI<', '>LỖI<']) assert.ok(h.includes(label), label);
  assert.ok(h.includes('&lt;script&gt;'));
  assert.ok(!h.includes('<script>'));
  assert.equal([...h.matchAll(/class="call-why"/g)].length, 2);
  assert.match(h, /call-why">lệnh không hợp lệ</);
  assert.match(h, /call-why">không có app</);
  // dòng OK không có lý do ngay cả khi bản ghi có trường why
  assert.ok(!S.callLines([{ cmd: 'ping', args: [], res: 'ok', why: 'x' }]).includes('call-why'));
});

test('callLines: mọi trường escape, kể cả lý do và lệnh có HTML; danh sách rỗng có câu báo', () => {
  const h = S.callLines([{ t: 1, cmd: '<img src=x onerror=1>', args: ['"a"', "'b'"], res: 'refused', why: '<b>x</b>' }]);
  assert.ok(!/<img|<b>/.test(h));
  assert.ok(h.includes('&lt;img') && h.includes('&quot;a&quot;') && h.includes('&#39;b&#39;') && h.includes('&lt;b&gt;'));
  assert.match(S.callLines([]), /Chưa có lần gọi nào/);
  assert.match(S.callLines(null), /Chưa có lần gọi nào/);
});

test('allowlistHtml: bốn nhóm, số đếm thật của agent, không có số cố định của bản mock-up', () => {
  const h = S.allowlistHtml(CMDS);
  for (const g of ['Chỉ đọc', 'Dịch vụ', 'App', 'Job nền']) assert.ok(h.includes(g), g);
  assert.ok(h.includes('36 lệnh'));
  assert.ok(h.includes('40 loại job nền'));
  assert.ok(!h.includes('38 lệnh'));
  assert.ok(h.includes('php-install') && h.includes('redis-install'));
  assert.ok(S.allowlistHtml({ ...CMDS, commands: [{ name: '<b>', group: 'read', desc: '"x"' }] }).includes('&lt;b&gt;'));
});

test('callLogCard / allowlistCard: status chưa tải (null) hiện dòng đang đọc, không có nút lọc', () => {
  for (const h of [S.callLogCard(null), S.allowlistCard(null)]) assert.ok(h.includes('Đang đọc trạng thái agent…'));
  assert.ok(!S.callLogCard(null).includes('data-calls-filter'));
});

test('callLogCard / allowlistCard: agent 0.9.0 (không có features) hiện gợi ý cập nhật kèm lệnh, status lỗi hiện lỗi', () => {
  const old = { ok: true, version: '0.9.0' };
  const cmd = S.updateCmd('/x/install-remote.sh', { host: 'h' });
  for (const h of [S.callLogCard(old, { cmd }), S.allowlistCard(old, { cmd })]) {
    assert.ok(h.includes('vpsctl 0.10.0'));
    assert.ok(h.includes('bash /x/install-remote.sh root@h'));
  }
  assert.ok(!S.callLogCard(old, { cmd }).includes('data-calls-filter'));
  assert.ok(S.callLogCard({ ok: false, error: 'mất <kết nối>' }).includes('mất &lt;kết nối&gt;'));
  // lời nhắc về sudo luôn hiện: lệnh bị chặn ở sudo không tới được agent
  assert.ok(S.callLogCard(old, { cmd }).includes('auth.log'));
});

test('callLogCard: có features thì hiện nhật ký trong khung, bộ lọc Tất cả / Bị từ chối đánh dấu đúng nút', () => {
  const h = S.callLogCard({ ok: true, features: FEATURES }, { calls: CALLS, filter: 'refused' });
  assert.ok(h.includes('class="calllog"'));
  assert.match(h, /data-calls-filter="refused" aria-pressed="true"/);
  assert.match(h, /data-calls-filter="all" aria-pressed="false"/);
  assert.ok(h.includes('Tất cả') && h.includes('Bị từ chối'));
});

test('updateCmd: giống lệnh của banner Agent cũ', () => {
  assert.equal(S.updateCmd('/x/install-remote.sh', { host: 'h' }), 'bash /x/install-remote.sh root@h');
  assert.equal(S.updateCmd(null, { host: 'h' }), 'bash vps/agent/install-remote.sh root@h');
});

test('loadCards: status còn đang chờ thì chưa gửi calls / commands, hai thẻ hiện dòng đang đọc', async () => {
  reset();
  let release;
  const gate = new Promise((r) => { release = r; });
  dom.onFetch(async (req) => {
    if (dom.kindOf(req) === 'status') { await gate; return { ok: true, version: '0.10.0', features: FEATURES }; }
    if (dom.kindOf(req) === 'calls') return { ok: true, calls: CALLS };
    return CMDS;
  });
  const { out, io } = ioFor();
  const p = S.loadCards(ctxFor(), io);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(kinds(), ['status']);
  assert.ok(out.calls.includes('Đang đọc trạng thái agent…') && out.allow.includes('Đang đọc trạng thái agent…'));
  release();
  await p;
  assert.deepEqual(kinds().sort(), ['calls', 'commands', 'status']);
  for (const r of dom.requests.filter((x) => dom.kindOf(x) !== 'status')) assert.equal(dom.serverOf(r), 'a');
  assert.ok(out.calls.includes('call-line') && out.calls.includes('TỪ CHỐI'));
  assert.ok(out.allow.includes('36 lệnh'));
});

test('loadCards: status về là 0.9.0 thì không có request calls / commands nào, hiện gợi ý', async () => {
  reset();
  dom.onFetch(async (req) => (dom.kindOf(req) === 'status' ? { ok: true, version: '0.9.0' } : { ok: true }));
  const { out, io } = ioFor();
  await S.loadCards(ctxFor(), io);
  assert.deepEqual(kinds(), ['status']);
  assert.ok(out.calls.includes('vpsctl 0.10.0') && out.allow.includes('vpsctl 0.10.0'));
  assert.ok(out.calls.includes('root@h.test'));
});

test('loadCards: status lỗi thì không gọi calls / commands, hai thẻ báo lỗi của status', async () => {
  reset();
  dom.onFetch(async (req) => (dom.kindOf(req) === 'status' ? { ok: false, error: 'Permission denied' } : { ok: true }));
  const { out, io } = ioFor();
  await S.loadCards(ctxFor(), io);
  assert.deepEqual(kinds(), ['status']);
  assert.ok(out.calls.includes('Permission denied') && out.allow.includes('Permission denied'));
});

test('loadCards: đổi server trong lúc chờ thì kết quả cũ bị bỏ và không gửi calls cho server cũ', async () => {
  reset();
  let cur = 'a';
  let release;
  const gate = new Promise((r) => { release = r; });
  dom.onFetch(async (req) => { if (dom.kindOf(req) === 'status') { await gate; return { ok: true, features: FEATURES }; } return { ok: true, calls: [] , ...CMDS }; });
  const { io } = ioFor();
  const p = S.loadCards({ ...ctxFor(), cur: () => cur }, io);
  await new Promise((r) => setTimeout(r, 10));
  cur = 'b';
  release();
  await p;
  assert.deepEqual(kinds(), ['status']);
});

test('setFilter: đổi bộ lọc chỉ đọc lại calls của server đã tải status, kèm filter trong yêu cầu', async () => {
  reset();
  dom.onFetch(async (req) => (dom.kindOf(req) === 'status' ? { ok: true, features: FEATURES } : dom.kindOf(req) === 'calls' ? { ok: true, calls: CALLS } : CMDS));
  const { io } = ioFor();
  await S.loadCards(ctxFor(), io);
  reset();
  await S.setFilter(ctxFor(), 'refused', io);
  assert.deepEqual(kinds(), ['calls']);
  assert.equal(new URL(dom.requests[0].url, 'http://x/').searchParams.get('filter'), 'refused');
  assert.equal(dom.serverOf(dom.requests[0]), 'a');
});

test('setFilter: chưa có status đã tải (server khác hoặc agent cũ) thì không gửi gì', async () => {
  reset();
  dom.onFetch(async (req) => (dom.kindOf(req) === 'status' ? { ok: true, version: '0.9.0' } : { ok: true }));
  const { io } = ioFor();
  await S.loadCards(ctxFor(), io);
  reset();
  await S.setFilter(ctxFor(), 'refused', io);
  await S.setFilter(ctxFor('b'), 'all', io);
  assert.deepEqual(kinds(), []);
});

test('initServers: mở trang servers thì hỏi status trước, calls / commands chỉ sau khi status có features; trang khác không gửi gì', async () => {
  reset();
  dom.onFetch(async (req) => (dom.kindOf(req) === 'status' ? { ok: true, features: FEATURES } : dom.kindOf(req) === 'calls' ? { ok: true, calls: [] } : CMDS));
  S.initServers(ctxFor());
  document.dispatchEvent(new CustomEvent('vps:sub', { detail: { sub: 'apps' } }));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(kinds(), []);
  document.dispatchEvent(new CustomEvent('vps:sub', { detail: { sub: 'servers' } }));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(kinds()[0], 'status');
  assert.deepEqual(kinds().slice(1).sort(), ['calls', 'commands']);
});
