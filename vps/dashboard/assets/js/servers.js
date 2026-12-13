/* VPS Portal: trang Máy chủ & kết nối (UI-04, AGLOG-01 phía dashboard) — nhật ký gọi agent và allowlist theo nhóm.
 * Hàm vẽ là hàm thuần (trả HTML đã escape). Quy tắc hạ cấp: không bao giờ gửi `calls` / `commands` trước khi status của
 * server đang chọn đã tải xong và hasFeature() đúng; agent 0.9.0 chỉ hiện một dòng gợi ý cập nhật. */
import { $, ask, esc, get, post, tag, toast, toastResult } from './core.js';
import { agentInfo, hasFeature } from './agent.js';
import { fleetState, loadFleet, reloadServer } from './fleet.js';
import { icon } from './icons.js';
import { href as routeHref } from './router.js';

let ctx = null;

/* ---------- lệnh sao chép ---------- */
/** Lệnh cập nhật agent (giống banner "Agent cũ"): bash <install-remote.sh> root@<host>. */
export const updateCmd = (installer, srv) => `bash ${installer || 'vps/agent/install-remote.sh'} root@${srv?.host ?? 'IP-VPS'}`;

/* ---------- nhật ký gọi agent ---------- */
const CALL_TAG = { ok: ['ok', 'OK'], refused: ['bad', 'TỪ CHỐI'], error: ['warn', 'LỖI'] };
const pad2 = (n) => String(n).padStart(2, '0');
const clock = (t) => {
  const d = new Date(Number(t) * 1000);
  return Number.isFinite(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` : '--:--:--';
};

/** Các dòng nhật ký: giờ, nhãn OK / TỪ CHỐI / LỖI, lệnh kèm đối số; dòng lý do nằm dưới lệnh bị từ chối và lệnh lỗi. Mọi trường đều qua esc(). */
export function callLines(calls) {
  const list = Array.isArray(calls) ? calls : [];
  if (!list.length) return '<div class="call-empty">Chưa có lần gọi nào.</div>';
  return list.map((c) => {
    const [cls, label] = CALL_TAG[c?.res] || ['warn', String(c?.res ?? '?').toUpperCase()];
    const args = Array.isArray(c?.args) ? c.args : [];
    const why = c?.res !== 'ok' && c?.why ? `<div class="call-why">${esc(c.why)}</div>` : '';
    return `<div class="call-line"><span class="call-t">${esc(clock(c?.t))}</span><span class="ctag ${cls}">${esc(label)}</span>`
      + `<span class="call-cmd mono">${esc([c?.cmd ?? '', ...args].join(' '))}</span>${why}</div>`;
  }).join('');
}

/* ---------- allowlist theo nhóm ---------- */
const GROUPS = [['read', 'Chỉ đọc'], ['service', 'Dịch vụ'], ['app', 'App']];

/** Bốn cột Chỉ đọc · Dịch vụ · App · Job nền với số đếm thật do agent báo (không có con số cố định). */
export function allowlistHtml(r) {
  const cmds = Array.isArray(r?.commands) ? r.commands : [];
  const jobs = Array.isArray(r?.jobs) ? r.jobs : [];
  const li = (name, desc) => `<li class="mono"${desc ? ` title="${esc(desc)}"` : ''}>${esc(name)}</li>`;
  const col = (title, items, n) => `<div class="allow-col"><h3>${esc(title)} <span class="muted small">${esc(n)}</span></h3><ul>${items.join('')}</ul></div>`;
  const cols = GROUPS.map(([g, title]) => {
    const own = cmds.filter((c) => c.group === g);
    return col(title, own.map((c) => li(c.name, c.desc)), own.length);
  });
  cols.push(col('Job nền', jobs.map((j) => li(j.name, j.title)), r?.jobs_count ?? jobs.length));
  return `<div class="allow-grid">${cols.join('')}</div>`
    + `<p class="note">${esc(r?.count ?? cmds.length)} lệnh · ${esc(r?.jobs_count ?? jobs.length)} loại job nền · tham số kiểm bằng regex</p>`;
}

/* ---------- hai thẻ: tải, hạ cấp, lỗi ---------- */
const LOADING = '<div class="muted">Đang đọc trạng thái agent…</div>';
const hint = (what, cmd) => `<p class="muted small">Agent trên server này chưa ${esc(what)} (cần vpsctl 0.10.0). Cập nhật: <code class="mono small">${esc(cmd)}</code></p>`;
const SUDO_NOTE = '<p class="note">Lệnh bị chặn ở sudo (ngoài vpsctl) không tới được agent; chỉ auth.log trên VPS thấy.</p>';

/** Phần chung của hai thẻ trước khi có dữ liệu: null (chưa tải status) → dòng đang đọc; status lỗi → lỗi; thiếu feature → gợi ý. null nghĩa là đã được phép gọi. */
function gate(status, feature, what, cmd) {
  if (!status) return LOADING;
  if (status.ok === false) return `<div class="muted">Không đọc được trạng thái agent: ${esc(status.error || 'lỗi')}</div>`;
  if (!hasFeature(status, feature)) return hint(what, cmd);
  return null;
}

/** Thẻ nhật ký. o = { calls, filter, error, cmd }; calls chưa có thì hiện "đang tải". */
export function callLogCard(status, o = {}) {
  const head = (extra = '') => `<div class="chart-head"><h2>Nhật ký gọi agent</h2>${extra}</div>`;
  const g = gate(status, 'calls', 'ghi nhật ký gọi', o.cmd ?? updateCmd(null, null));
  if (g !== null) return head() + g + SUDO_NOTE;
  const f = o.filter === 'refused' ? 'refused' : 'all';
  const btn = (v, label) => `<button type="button" class="sm" data-calls-filter="${v}" aria-pressed="${f === v}">${label}</button>`;
  const body = o.error ? `<div class="muted">Không đọc được nhật ký: ${esc(o.error)}</div>`
    : o.calls ? `<div class="calllog" role="log" tabindex="0" aria-label="Nhật ký gọi agent">${callLines(o.calls)}</div>` : '<div class="muted">đang tải…</div>';
  return head(`<div class="actions">${btn('all', 'Tất cả')}${btn('refused', 'Bị từ chối')}</div>`) + body + SUDO_NOTE;
}

/** Thẻ allowlist. o = { data, error, cmd }. */
export function allowlistCard(status, o = {}) {
  const head = '<div class="chart-head"><h2>Agent được phép chạy gì</h2></div>';
  const g = gate(status, 'commands', 'báo danh sách lệnh', o.cmd ?? updateCmd(null, null));
  if (g !== null) return head + g;
  return head + (o.error ? `<div class="muted">Không đọc được allowlist: ${esc(o.error)}</div>` : o.data ? allowlistHtml(o.data) : '<div class="muted">đang tải…</div>');
}

const putCard = (card, html) => { $(card === 'calls' ? '#c-calls' : '#c-allow').innerHTML = html; };
const DEFAULT_IO = { get, put: putCard };

let seq = 0;
let filter = 'all';
let view = { id: null, st: null };   // status đã tải của server đang xem: chỉ khi có nó mới được gửi calls / commands

const cmdFor = (c, id) => updateCmd(c.installer?.(), (c.servers?.() || []).find((s) => s.id === id));

/**
 * Tải hai thẻ cho server đang chọn. Chụp id một lần trước await đầu tiên (CORE-08). Thứ tự bắt buộc:
 * status (bản fleet đã tải thì dùng lại, không thì ?part=status) → quyết định theo status đã tải → calls / commands.
 */
export async function loadCards(c, io = DEFAULT_IO) {
  const id = c.cur();
  const mine = ++seq;
  const live = () => mine === seq && id === c.cur();
  view = { id: null, st: null };
  if (!id) {
    io.put('calls', '<div class="muted">Chọn hoặc thêm một server để xem nhật ký gọi agent.</div>');
    io.put('allow', '<div class="muted">Chọn hoặc thêm một server để xem allowlist của agent.</div>');
    return;
  }
  const cmd = cmdFor(c, id);
  io.put('calls', callLogCard(null, { cmd }));
  io.put('allow', allowlistCard(null, { cmd }));
  const rec = fleetState()[id];
  let st;
  if (rec?.live && rec.status?.ok) st = rec.status;
  else {
    try { st = await io.get('status', '&id=' + encodeURIComponent(id)); } catch (e) { st = { ok: false, error: e.message }; }
  }
  if (!live()) return;
  const wantCalls = st?.ok && hasFeature(st, 'calls');
  const wantCmds = st?.ok && hasFeature(st, 'commands');
  view = { id, st: st?.ok ? st : null };
  io.put('calls', callLogCard(st, { cmd, filter }));
  io.put('allow', allowlistCard(st, { cmd }));
  await Promise.all([
    wantCalls ? loadCalls(c, io, id, st, mine) : null,
    wantCmds ? io.get('commands', '&id=' + encodeURIComponent(id)).catch((e) => ({ ok: false, error: e.message })).then((r) => {
      if (!live()) return;
      io.put('allow', allowlistCard(st, r.ok ? { cmd, data: r } : { cmd, error: r.error || 'lỗi' }));
    }) : null,
  ]);
}

async function loadCalls(c, io, id, st, mine = seq) {
  const r = await io.get('calls', `&id=${encodeURIComponent(id)}&n=50&filter=${filter}`).catch((e) => ({ ok: false, error: e.message }));
  if (mine !== seq || id !== c.cur()) return;
  const cmd = cmdFor(c, id);
  io.put('calls', callLogCard(st, r.ok ? { cmd, filter, calls: r.calls || [] } : { cmd, filter, error: r.error || 'lỗi' }));
}

/** Đổi bộ lọc Tất cả / Bị từ chối: chỉ đọc lại nhật ký, và chỉ khi status của server đang chọn đã tải và có `calls`. */
export async function setFilter(c, value, io = DEFAULT_IO) {
  filter = value === 'refused' ? 'refused' : 'all';
  const id = c.cur();
  if (!id || view.id !== id || !view.st || !hasFeature(view.st, 'calls')) return;
  io.put('calls', callLogCard(view.st, { cmd: cmdFor(c, id), filter }));
  await loadCalls(c, io, id, view.st);
}

/* ---------- đường đi của một lệnh ---------- */
/** Dải năm bước dashboard → vpsctl; chỉ là lời giải thích tĩnh, không phải số liệu mẫu. */
export function pathStrip(user = 'panel') {
  const steps = [['grid', 'Dashboard', 'máy này'], ['key', 'SSH key ed25519', 'BatchMode'], ['lock', `user ${user}`, 'restrict'],
    ['terminal', 'sudo -n', 'chỉ chạy vpsctl'], ['shield-check', 'vpsctl', 'allowlist · JSON']];
  const items = steps.map(([ic, t, sub], i) => `<li class="path-step">${icon(ic)}<span class="path-t">${esc(t)}</span><span class="muted small">${esc(sub)}</span></li>`
    + (i < steps.length - 1 ? `<li class="path-arrow" aria-hidden="true">${icon('chevron-right')}</li>` : '')).join('');
  return `<div class="chart-head"><h2>Đường đi của một lệnh</h2></div><ol class="path-strip" aria-label="Đường đi của một lệnh">${items}</ol>`
    + '<p class="note">Mỗi lệnh dashboard gửi đi đều qua đủ năm bước này; lệnh nằm ngoài allowlist bị vpsctl từ chối.</p>';
}

/* ---------- bảng server ---------- */
const hrefServer = (id) => routeHref('servers', { srv: id });

/** Bảng Tên · Địa chỉ · Trạng thái · Độ trễ · Agent · OS · Thao tác. state = fleetState(); sel = id server đang chọn. */
export function serverRows(servers, state = {}, sel = null) {
  if (!servers.length) return '<div class="muted">Chưa có server nào. Thêm server ở form bên dưới.</div>';
  const rows = servers.map((s) => {
    const rec = state[s.id];
    const st = rec?.status || null;
    const ai = agentInfo(st || s.last || null);
    const failed = rec?.live === false;
    const status = rec?.live === true ? tag('ok', 'đã kết nối') : failed ? tag('bad', 'mất kết nối') : tag('unk', 'chưa đo');
    const why = failed ? `<div class="srv-err small">${esc(rec.error || 'lỗi')}</div>` : '';
    const ms = rec?.live === true && st?._ms != null ? `${esc(st._ms)} ms` : '–';
    const agent = ai.unknown ? '–' : `<span class="mono">${esc(ai.version ?? 'không rõ')}</span>${ai.old ? ' ' + tag('warn', 'cũ', 'Cũ hơn bản dashboard cần') : ''}`;
    const os = st?.os?.name ?? s.last?.os ?? null;
    const act = failed ? `<button type="button" class="sm" data-act="retry" data-srv="${esc(s.id)}">Thử lại</button>`
      : s.id === sel ? '<span class="muted small">Đang chọn</span>' : `<a class="btn sm" href="${esc(hrefServer(s.id))}">Chọn</a>`;
    return `<tr${s.id === sel ? ' class="sel"' : ''}><td><a class="row-title" href="${esc(hrefServer(s.id))}"${s.id === sel ? ' aria-current="true"' : ''}>${esc(s.name)}</a></td>`
      + `<td class="mono small">${esc(s.host)}:${esc(s.port)}</td><td>${status}${why}</td><td class="num">${ms}</td><td>${agent}</td>`
      + `<td class="small">${os ? esc(os) : '–'}</td><td class="actions">${act}</td></tr>`;
  }).join('');
  return `<div class="scroll"><table class="srv-table"><tr><th>Tên</th><th>Địa chỉ</th><th>Trạng thái</th><th class="num">Độ trễ</th><th>Agent</th><th>OS</th><th>Thao tác</th></tr>${rows}</table></div>`;
}

/* ---------- chi tiết kết nối và bốn kiểm tra ---------- */
/** Lệnh SSH vào server (Terminal chỉ sao chép lệnh, không có terminal web). */
export const sshCmd = (s) => `ssh -p ${s.port || 22} ${s.user}@${s.host}`;

const CHECK_TEXT = { ok: 'đạt', bad: 'không đạt', unk: 'chưa rõ' };
const check = (label, level) => ({ label, level, text: CHECK_TEXT[level] });

/**
 * Bốn kiểm tra từ dữ liệu thật. rec = bản ghi fleet của server, lastTest = kết quả server-test gần nhất { ok, conn }.
 * Kết quả kiểm tra tay mới hơn bản ghi fleet. Lỗi ở tầng SSH (conn false): đăng nhập bằng key không đạt, sudo chưa rõ;
 * lệnh từ xa lỗi (conn true): đăng nhập đạt, sudo -n vpsctl không đạt.
 */
export function checks(srv, rec, lastTest = null) {
  const good = lastTest ? lastTest.ok : rec?.live === true;
  const failed = lastTest ? !lastTest.ok : rec?.live === false;
  const conn = lastTest ? !!lastTest.conn : !!rec?.conn;
  const login = good ? 'ok' : failed ? (conn ? 'ok' : 'bad') : 'unk';
  const sudo = good ? 'ok' : failed ? (conn ? 'bad' : 'unk') : 'unk';
  const ai = agentInfo(rec?.status || srv?.last || null);
  const pw = rec?.status?.security?.ssh_password;
  return [
    check('Đăng nhập bằng key (BatchMode)', login),
    check('sudo -n vpsctl ping', sudo),
    check('Bản agent khớp', ai.unknown ? 'unk' : ai.old ? 'bad' : 'ok'),
    check('SSH chỉ nhận key', pw === false ? 'ok' : pw === true ? 'bad' : 'unk'),
  ];
}

const keyShort = (pub, n) => { const [type, data = ''] = String(pub).split(/\s+/); return `${type} ${data.slice(0, n)}…`; };
const persistText = (sec) => {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return 'ControlMaster: dùng lại kết nối SSH giữa các lệnh';
  return `ControlMaster: dùng lại kết nối SSH, tự đóng sau ${n >= 60 ? Math.round(n / 60) + ' phút' : n + ' giây'} không dùng`;
};

/** Chi tiết kết nối của server đang chọn: host key, key dashboard, dòng restrict và sudoers, ControlMaster, bốn kiểm tra, các nút. */
export function connDetails(srv, rec, pubkey, persist, o = {}) {
  const id = esc(srv.id);
  const btn = (act, label, cls = '') => `<button type="button" class="sm${cls}" data-act="${act}" data-srv="${id}">${label}</button>`;
  const dash = pubkey ? `<span class="mono">${esc(keyShort(pubkey, 24))}</span> ${btn('copy-pub', 'Sao chép key')}`
    : '<span class="muted">chưa có key: tạo ở mục Chuẩn bị VPS bên dưới</span>';
  const restrict = pubkey ? `<code class="mono small">restrict ${esc(keyShort(pubkey, 12))}</code><div class="muted small">trong authorized_keys của user ${esc(srv.user)}: không chuyển tiếp cổng, agent, X11 và không cấp pty</div>`
    : '<span class="muted">có sau khi dashboard có key</span>';
  const list = checks(srv, rec, o.lastTest).map((c) => `<li>${tag(c.level, c.text)}<span>${esc(c.label)}</span></li>`).join('');
  return `<div class="chart-head"><h2>Kết nối tới <span class="mono">${esc(srv.name)}</span></h2></div>
    <div class="kv">
      <div>Đích SSH</div><div class="mono">${esc(srv.user)}@${esc(srv.host)}:${esc(srv.port)}</div>
      <div>Host key đã ghim</div><div>${srv.fingerprint ? `<span class="mono">${esc(srv.fingerprint)}</span>` : '<span class="muted">chưa kết nối lần nào</span>'}</div>
      <div>Key của dashboard</div><div>${dash}</div>
      <div>Dòng restrict</div><div>${restrict}</div>
      <div>Dòng sudoers</div><div><code class="mono small">${esc(srv.user)} ALL=(root) NOPASSWD: /usr/local/bin/vpsctl</code></div>
      <div>Tái dùng kết nối</div><div>${esc(persistText(persist))}</div>
    </div>
    <div class="conn-checks"><div class="chart-head"><h3>Bốn kiểm tra</h3>${btn('test', 'Kiểm tra lại')}</div><ul class="checks">${list}</ul></div>
    <div class="actions conn-actions">${btn('copy-ssh', `${icon('terminal')}Sao chép lệnh SSH`)}${btn('copy-update', 'Sao chép lệnh cập nhật agent')}${btn('edit', 'Sửa')}`
    + `${srv.fingerprint ? btn('forget', 'Quên host key', '') : ''}${btn('delete', 'Gỡ khỏi dashboard', ' danger conn-del')}</div>`;
}

/* ---------- chuẩn bị VPS (một lần) ---------- */
/** HTML thẻ Chuẩn bị VPS: key của dashboard, lệnh install-remote.sh, form bên dưới. */
export function setupHtml(pubkey, installer) {
  const target = 'root@IP-VPS';
  return `<h2>Chuẩn bị VPS (một lần)</h2>
    <ol class="steps">
      <li>${pubkey ? `Key của dashboard: <code class="mono small">${esc(pubkey.slice(0, 40))}…</code>` : 'Dashboard chưa có key SSH. <button type="button" class="sm primary" id="key-create">Tạo key</button> (hoặc để bước 2 tự tạo).'}</li>
      <li>Trong terminal WSL, chạy (thay <span class="mono">${target}</span> bằng tên Host trong <span class="mono">~/.ssh/config</span> hoặc <span class="mono">root@ip</span>):
        <div class="copy"><code id="inst-cmd">bash ${esc(installer || 'vps/agent/install-remote.sh')} ${target}</code><button type="button" class="sm" id="inst-copy">Sao chép</button></div>
        Script dùng quyền SSH sẵn có của bạn để: tạo user <span class="mono">panel</span> (chỉ vào bằng key của dashboard), cho phép
        <span class="mono">panel</span> chạy <b>đúng một lệnh</b> <span class="mono">sudo /usr/local/bin/vpsctl</span>, cài vpsctl.
        Không đụng cấu hình hay dịch vụ đang có trên VPS.</li>
      <li>Điền form bên dưới (host, cổng SSH thật của VPS, user <span class="mono">panel</span>) rồi lưu.</li>
    </ol>`;
}
export function renderSetup() {
  if (!ctx) return;
  $('#c-setup').innerHTML = setupHtml(ctx.pubkey?.(), ctx.installer?.());
  const f = $('#srvForm');
  if (!f.dataset.edit) f.querySelector('button[type=submit]').textContent = 'Lưu & kết nối thử';
}

/* ---------- vẽ cả trang ---------- */
const tests = {};     // id server → kết quả server-test gần nhất (bị bỏ khi bản ghi fleet của server đó mới hơn)
let active = false;   // trang Máy chủ đang hiện

const panelUser = (servers, sel) => (servers.find((s) => s.id === sel) || servers[0])?.user || 'panel';

/** Mô tả đầu trang: số server thật và user SSH thật. app.js gọi hàm này vì setTitle() chạy sau sự kiện vps:sub. */
export function serversDesc(servers, sel = null) {
  if (!servers.length) return 'Chưa có server nào, thêm server để bắt đầu.';
  return `${servers.length} server · kết nối qua SSH bằng user ${panelUser(servers, sel)}, mỗi lệnh đi qua allowlist của vpsctl`;
}

/** Nút chính của đầu trang: đưa con trỏ vào form thêm server (đang sửa dở thì thoát chế độ sửa). */
export const primaryHtml = () => '<button type="button" class="primary" data-add-server>Thêm server</button>';
function focusAddForm() {
  const f = $('#srvForm');
  if (f.dataset.edit) { delete f.dataset.edit; f.reset(); ctx.retitle?.(); }
  renderSetup();
  f.scrollIntoView?.({ block: 'center' });
  f.name.focus();
}

/** Dải đường đi, bảng server và chi tiết kết nối (vẽ lại được nhiều lần, không động tới hai thẻ agent hay form). */
export function renderTable() {
  if (!ctx) return;
  const servers = ctx.servers(), st = fleetState(), sel = ctx.cur();
  $('#c-path').innerHTML = pathStrip(panelUser(servers, sel));
  $('#c-servers').innerHTML = '<div class="chart-head"><h2>Server</h2></div>' + serverRows(servers, st, sel);
  const s = servers.find((x) => x.id === sel);
  $('#c-conn').innerHTML = s ? connDetails(s, st[s.id], ctx.pubkey?.(), ctx.persist?.(), { lastTest: tests[s.id] })
    : '<div class="muted">Chọn một server để xem chi tiết kết nối.</div>';
}

/* ---------- hành động: mọi nút mang data-srv, server đọc từ nút trước mọi await (CORE-08) ---------- */
const copyText = (text, msg) => navigator.clipboard.writeText(text).then(() => toast(msg), () => toast('Trình duyệt chặn clipboard, chép tay: ' + text, 'bad', 9000));
const ACT_IO = { post, ask, toast, toastResult, copy: copyText };

/** Xử lý một nút data-act của trang; `ds` là dataset của nút. io thay được trong test. */
export async function onServerAction(ds, io = ACT_IO) {
  const id = ds.srv;
  const s = ctx?.servers().find((x) => x.id === id);
  if (!s) return;
  const act = ds.act;
  if (act === 'copy-ssh') return io.copy(sshCmd(s), 'Đã sao chép lệnh SSH');
  if (act === 'copy-update') return io.copy(updateCmd(ctx.installer?.(), s), 'Đã sao chép lệnh cập nhật agent');
  if (act === 'copy-pub') {
    const pub = ctx.pubkey?.();
    return pub ? io.copy(pub, 'Đã sao chép key của dashboard') : undefined;
  }
  if (act === 'test' || act === 'retry') {
    const r = await io.post('server-test', { id });
    tests[id] = r;
    io.toastResult(r);
    if (r.ok) await ctx.reloadServers();
    renderTable();
    reloadServer(id).then(() => { if (id === ctx.cur()) ctx.reload?.(); });
    return;
  }
  if (act === 'edit') {
    const f = $('#srvForm');
    f.dataset.edit = s.id;
    f.name.value = s.name; f.host.value = s.host; f.port.value = s.port; f.user.value = s.user;
    f.querySelector('button[type=submit]').textContent = 'Lưu thay đổi';
    ctx.retitle?.();
    f.scrollIntoView?.({ block: 'center' });
    f.name.focus();
    return;
  }
  if (act === 'forget') {
    if (!(await io.ask({ title: `Quên host key của ${s.host}?`, danger: true, ok: 'Quên host key', body: 'Lần kết nối tới sẽ tin host key mới mà không hỏi.', impact: ['Chỉ làm khi biết chắc VPS vừa được cài lại', 'Nếu không, host key đổi có thể là dấu hiệu bị giả mạo (MITM)'] }))) return;
    io.toastResult(await io.post('hostkey-forget', { id }));
    await ctx.reloadServers();
    renderTable();
    return;
  }
  if (act === 'delete') {
    if (!(await io.ask({ title: `Xóa ${s.name} khỏi dashboard?`, danger: true, ok: 'Xóa khỏi dashboard', body: 'Chỉ xóa khỏi danh sách ở máy này. VPS không bị thay đổi: user panel, vpsctl, app đang chạy vẫn còn; thêm lại được bất cứ lúc nào.' }))) return;
    const r = await io.post('server-delete', { id });
    io.toastResult(r);
    if (r.ok) {
      await ctx.reloadServers();
      const rest = ctx.servers();
      ctx.goto?.(rest.length ? routeHref('overview', { srv: rest[0].id }) : '#add');
    }
  }
}

/** Lưu server (thêm hoặc sửa) từ form, rồi chọn server đó và thử kết nối. */
async function saveForm(f) {
  const body = { name: f.name.value, host: f.host.value, port: +f.port.value, user: f.user.value };
  if (f.dataset.edit) Object.assign(body, { id: f.dataset.edit, update: true });
  const r = await post('server-save', body);
  if (!r.ok) { toastResult(r); return; }
  toast(r.out);
  delete f.dataset.edit; f.reset();
  await ctx.reloadServers();
  ctx.goto?.(hrefServer(r.id));
  loadFleet(ctx.servers());
  const t = await post('server-test', { id: r.id });
  tests[r.id] = t;
  toastResult(t);
  if (t.ok) await ctx.reloadServers();
  renderSetup(); renderTable();
}

export function initServers(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => {
    active = e.detail?.sub === 'servers';
    if (!active) return;
    $('#page-primary').innerHTML = primaryHtml();
    renderSetup(); renderTable();
    loadCards(ctx);
  });
  document.addEventListener('vps:fleet', (e) => {
    delete tests[e.detail];   // bản ghi fleet mới hơn kết quả kiểm tra tay
    if (active) renderTable();
  });
  $('#reload').addEventListener('click', () => { if (active) loadCards(ctx); });
  $('#page-primary').addEventListener('click', (e) => { if (e.target.closest('[data-add-server]')) focusAddForm(); });
  $('[data-pane=servers]').addEventListener('click', async (e) => {
    const f = e.target.closest('[data-calls-filter]');
    if (f) { setFilter(ctx, f.dataset.callsFilter); return; }
    if (e.target.id === 'key-create') { const r = await post('key-create'); toastResult(r); if (r.ok) { await ctx.reloadServers(); renderSetup(); renderTable(); } return; }
    if (e.target.id === 'inst-copy') { copyText($('#inst-cmd').textContent, 'Đã sao chép'); return; }
    const b = e.target.closest('button[data-act]');
    if (b) onServerAction(b.dataset);
  });
  $('#srvForm').addEventListener('submit', (e) => { e.preventDefault(); saveForm(e.target); });
}
