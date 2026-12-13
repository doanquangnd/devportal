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

/* ---------- đường đi, bảng server, chi tiết kết nối, hành động (Task 2) ---------- */
const SRVS = [
  { id: 'a', name: 'lab <b>a</b>', host: 'a.test', port: 2222, user: 'panel', fingerprint: 'SHA256:abc', last: { version: '0.10.0', types: ['static'], os: 'Ubuntu 24.04' } },
  { id: 'b', name: 'bad', host: 'b.test', port: 22, user: 'panel', fingerprint: null, last: { version: '0.8.0', os: 'Debian' } },
  { id: 'c', name: 'old', host: 'c.test', port: 22, user: 'panel', fingerprint: null, last: null },
];
const FLEET = {
  a: { id: 'a', live: true, status: { ok: true, version: '0.10.0', types: ['static'], _ms: 42, os: { name: 'Ubuntu 24.04' }, security: { ssh_password: false } }, conn: true },
  b: { id: 'b', live: false, status: null, error: 'Connection <refused>', conn: false },
  c: { id: 'c', live: true, status: { ok: true, version: '0.8.0', types: ['static'], _ms: 7, os: { name: 'Debian' }, security: { ssh_password: true } }, conn: true },
};

test('pathStrip: năm bước từ Dashboard tới vpsctl, user lấy từ server, không có số liệu mẫu', () => {
  const h = S.pathStrip('deploy');
  for (const t of ['Dashboard', 'SSH key ed25519', 'BatchMode', 'user deploy', 'restrict', 'sudo -n', 'vpsctl', 'allowlist · JSON']) assert.ok(h.includes(t), t);
  assert.equal([...h.matchAll(/class="path-step"/g)].length, 5);
  assert.equal([...h.matchAll(/class="path-arrow"/g)].length, 4);
  assert.ok(S.pathStrip('<x>').includes('user &lt;x&gt;'));
});

test('serverRows: dòng đang chọn có lớp sel, server lỗi hiện lý do đã escape và nút Thử lại, agent cũ có nhãn cũ', () => {
  const h = S.serverRows(SRVS, FLEET, 'a');
  assert.equal([...h.matchAll(/<tr class="sel">/g)].length, 1);
  assert.match(h, /<tr class="sel"><td><a class="row-title"[^>]*>lab &lt;b&gt;a&lt;\/b&gt;/);
  assert.ok(!h.includes('<b>a</b>'));
  assert.ok(h.includes('42 ms') && h.includes('7 ms'));
  assert.ok(h.includes('Connection &lt;refused&gt;') && !h.includes('<refused>'));
  assert.match(h, /data-act="retry" data-srv="b">Thử lại</);
  assert.equal([...h.matchAll(/data-act="retry"/g)].length, 1);
  // agent 0.8.0 (< AGENT_MIN) của server c có tag cũ; server a (0.10.0) không có
  const rowC = h.split('<tr').find((r) => r.includes('>old<'));
  const rowA = h.split('<tr').find((r) => r.includes('0.10.0'));
  assert.ok(rowC.includes('<span>cũ</span>'));
  assert.ok(!rowA.includes('<span>cũ</span>'));
  for (const col of ['Tên', 'Địa chỉ', 'Trạng thái', 'Độ trễ', 'Agent', 'OS', 'Thao tác']) assert.ok(h.includes(`>${col}</th>`) || h.includes(`">${col}</th>`), col);
  assert.ok(h.includes('a.test:2222'));
});

test('serverRows: chưa có bản ghi fleet thì chưa đo, rỗng thì có câu hướng dẫn; không có style inline', () => {
  const h = S.serverRows(SRVS, {}, null);
  assert.ok(h.includes('chưa đo'));
  assert.equal([...h.matchAll(/class="sel"/g)].length, 0);
  assert.match(S.serverRows([], {}, null), /Chưa có server nào/);
});

test('checks: bốn mục đạt / không đạt / chưa rõ theo dữ liệu thật', () => {
  const ok = S.checks(SRVS[0], FLEET.a);
  assert.deepEqual(ok.map((c) => c.label), ['Đăng nhập bằng key (BatchMode)', 'sudo -n vpsctl ping', 'Bản agent khớp', 'SSH chỉ nhận key']);
  assert.deepEqual(ok.map((c) => c.text), ['đạt', 'đạt', 'đạt', 'đạt']);
  // server c: agent cũ, SSH còn nhận mật khẩu
  assert.deepEqual(S.checks(SRVS[2], FLEET.c).map((c) => c.text), ['đạt', 'đạt', 'không đạt', 'không đạt']);
  // lỗi tầng SSH: đăng nhập không đạt, sudo chưa rõ; không có dữ liệu → chưa rõ hết
  assert.deepEqual(S.checks(SRVS[1], FLEET.b).slice(0, 2).map((c) => c.text), ['không đạt', 'chưa rõ']);
  assert.deepEqual(S.checks({ id: 'z', last: null }, undefined).map((c) => c.text), ['chưa rõ', 'chưa rõ', 'chưa rõ', 'chưa rõ']);
  // lệnh từ xa lỗi (sudo): đăng nhập đạt, sudo không đạt
  assert.deepEqual(S.checks(SRVS[0], { live: false, conn: true, error: 'sudo: a password is required' }).slice(0, 2).map((c) => c.text), ['đạt', 'không đạt']);
  // kết quả kiểm tra tay mới hơn bản ghi fleet
  assert.deepEqual(S.checks(SRVS[1], FLEET.b, { ok: true }).slice(0, 2).map((c) => c.text), ['đạt', 'đạt']);
  assert.deepEqual(S.checks(SRVS[0], FLEET.a, { ok: false, conn: false }).slice(0, 2).map((c) => c.text), ['không đạt', 'chưa rõ']);
});

test('sshCmd và updateCmd: đúng lệnh sao chép', () => {
  assert.equal(S.sshCmd({ user: 'panel', host: 'h', port: 2222 }), 'ssh -p 2222 panel@h');
  assert.equal(S.updateCmd('/x/install-remote.sh', { host: 'h' }), 'bash /x/install-remote.sh root@h');
});

const PUB = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKeyBodyThatIsLong vps-portal@lab';

test('connDetails: host key, key dashboard rút gọn, restrict, sudoers, ControlMaster theo persist thật, không đếm ngược', () => {
  const h = S.connDetails(SRVS[0], FLEET.a, PUB, 600);
  assert.ok(h.includes('SHA256:abc'));
  assert.ok(h.includes('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA…'));
  assert.ok(!h.includes('ExampleKeyBody'));
  assert.ok(h.includes('restrict ssh-ed25519'));
  assert.ok(h.includes('panel ALL=(root) NOPASSWD: /usr/local/bin/vpsctl'));
  assert.ok(h.includes('tự đóng sau 10 phút không dùng'));
  assert.ok(!/còn \d|đếm ngược|countdown/i.test(h));
  assert.ok(S.connDetails(SRVS[0], FLEET.a, PUB, 90).includes('tự đóng sau 2 phút'));
  assert.ok(S.connDetails(SRVS[0], FLEET.a, PUB, null).includes('dùng lại kết nối SSH giữa các lệnh'));
  assert.ok(S.connDetails(SRVS[1], FLEET.b, null, 600).includes('chưa kết nối lần nào'));
  assert.ok(S.connDetails(SRVS[1], FLEET.b, null, 600).includes('chưa có key'));
});

test('connDetails: nút hành động mang data-srv, Quên host key chỉ khi có host key, không có Thay khóa, Gỡ khỏi dashboard nằm bên phải', () => {
  const h = S.connDetails(SRVS[0], FLEET.a, PUB, 600);
  for (const a of ['test', 'edit', 'forget', 'delete', 'copy-ssh', 'copy-update']) assert.ok(h.includes(`data-act="${a}" data-srv="a"`), a);
  assert.ok(!S.connDetails(SRVS[1], FLEET.b, PUB, 600).includes('data-act="forget"'));
  assert.ok(!/Thay khóa/.test(h));
  assert.match(h, /class="sm danger conn-del" data-act="delete" data-srv="a">Gỡ khỏi dashboard</);
  // tên server có HTML bị escape ở tiêu đề
  assert.ok(h.includes('lab &lt;b&gt;a&lt;/b&gt;') && !h.includes('<b>a</b>'));
});

test('setupHtml: key chưa có thì có nút Tạo key, lệnh cài dùng đường dẫn installer đã escape', () => {
  assert.ok(S.setupHtml(null, '/x/<i>.sh').includes('id="key-create"'));
  assert.ok(S.setupHtml(null, '/x/<i>.sh').includes('/x/&lt;i&gt;.sh'));
  assert.ok(!S.setupHtml(PUB, null).includes('id="key-create"'));
  assert.ok(S.setupHtml(PUB, null).includes('vps/agent/install-remote.sh root@IP-VPS'));
});

/** io giả cho onServerAction: ghi lại các lần gọi; ask trả `yes`. */
function actIo(yes = true) {
  const calls = [];
  return { calls, io: {
    post: async (act, body) => { calls.push(['post', act, body]); return { ok: true, out: 'ok', ...(act === 'server-test' ? { fingerprint: 'x' } : {}) }; },
    ask: async (o) => { calls.push(['ask', o.title, o.danger]); return yes; },
    toast: () => {}, toastResult: () => {},
    copy: (text, msg) => { calls.push(['copy', text, msg]); },
  } };
}
function initWith(over = {}) {
  const gone = [];
  S.initServers({ cur: () => 'a', servers: () => SRVS, installer: () => '/x/install-remote.sh', pubkey: () => PUB, persist: () => 600,
    reloadServers: async () => {}, reload: () => {}, retitle: () => {}, goto: (h) => gone.push(h), ...over });
  return gone;
}

test('onServerAction: Thử lại / Kiểm tra lại gửi server-test tới server của nút dù đang chọn server khác', async () => {
  const gone = initWith();
  reset();
  dom.onFetch(async () => ({ ok: true }));
  const { calls, io } = actIo();
  await S.onServerAction({ act: 'retry', srv: 'b' }, io);
  assert.deepEqual(calls, [['post', 'server-test', { id: 'b' }]]);
  assert.deepEqual(gone, []);
});

test('onServerAction: copy-ssh và copy-update sao chép lệnh của server trên nút, không phải server đang chọn', async () => {
  initWith();
  const { calls, io } = actIo();
  await S.onServerAction({ act: 'copy-ssh', srv: 'a' }, io);
  await S.onServerAction({ act: 'copy-update', srv: 'b' }, io);
  await S.onServerAction({ act: 'copy-pub', srv: 'a' }, io);
  assert.deepEqual(calls.map((c) => c[1]), ['ssh -p 2222 panel@a.test', 'bash /x/install-remote.sh root@b.test', PUB]);
});

test('onServerAction: Gỡ khỏi dashboard và Quên host key hỏi trước (danger), từ chối thì không POST, đồng ý thì POST đúng id', async () => {
  const gone = initWith();
  const no = actIo(false);
  await S.onServerAction({ act: 'delete', srv: 'b' }, no.io);
  await S.onServerAction({ act: 'forget', srv: 'a' }, no.io);
  assert.deepEqual(no.calls.map((c) => c[0]), ['ask', 'ask']);
  assert.ok(no.calls.every((c) => c[2] === true));
  assert.deepEqual(gone, []);
  const yes = actIo(true);
  await S.onServerAction({ act: 'delete', srv: 'b' }, yes.io);
  assert.deepEqual(yes.calls.filter((c) => c[0] === 'post'), [['post', 'server-delete', { id: 'b' }]]);
  assert.deepEqual(gone, ['#p=overview&srv=a']);   // còn server → về Tổng quan của server đầu tiên
  await S.onServerAction({ act: 'forget', srv: 'a' }, yes.io);
  assert.deepEqual(yes.calls.filter((c) => c[0] === 'post').pop(), ['post', 'hostkey-forget', { id: 'a' }]);
});

test('onServerAction: nút của server đã biến mất hoặc không có data-srv thì không làm gì', async () => {
  initWith();
  const { calls, io } = actIo();
  await S.onServerAction({ act: 'delete', srv: 'zzz' }, io);
  await S.onServerAction({ act: 'delete' }, io);
  assert.deepEqual(calls, []);
});

test('servers.js: không có thuộc tính style inline, không có Thay khóa, không có terminal web', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../assets/js/servers.js', import.meta.url), 'utf8');
  assert.ok(!/style="/.test(src));
  assert.ok(!/Thay khóa/.test(src));
  assert.ok(!/xterm|websocket/i.test(src));
});

/* ---------- đầu trang, đáp ứng, không style inline (Task 3) ---------- */
test('serversDesc: số server thật và user SSH thật của server đang chọn', () => {
  const two = [{ id: 'a', user: 'deploy' }, { id: 'b', user: 'panel' }];
  assert.equal(S.serversDesc(two, 'a'), '2 server · kết nối qua SSH bằng user deploy, mỗi lệnh đi qua allowlist của vpsctl');
  assert.ok(S.serversDesc(two, 'b').includes('user panel'));
  assert.ok(S.serversDesc(two, null).includes('user deploy'));   // chưa chọn: server đầu tiên
  assert.match(S.serversDesc([]), /Chưa có server nào/);
});

test('primaryHtml: nút Thêm server là nút chính, không phải liên kết ngoài trang', () => {
  assert.match(S.primaryHtml(), /^<button type="button" class="primary" data-add-server>Thêm server<\/button>$/);
});

test('servers.css: có khối dưới 820px, bảng cuộn ngang, nhật ký có chiều cao tối đa, mọi style nằm trong CSS', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../assets/css/servers.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 820px\)/);
  assert.match(css, /\.calllog\{[^}]*max-height:\d+px;[^}]*overflow:auto/);
  const html = readFileSync(new URL('../index.php', import.meta.url), 'utf8');
  assert.ok(!/id="c-(path|servers|conn|allow|calls)"[^>]*style=/.test(html));
  assert.ok(S.serverRows(SRVS, FLEET, 'a').includes('class="scroll"'));
});
