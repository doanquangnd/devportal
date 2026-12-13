/* VPS Portal: trang Máy chủ & kết nối (UI-04, AGLOG-01 phía dashboard) — nhật ký gọi agent và allowlist theo nhóm.
 * Hàm vẽ là hàm thuần (trả HTML đã escape). Quy tắc hạ cấp: không bao giờ gửi `calls` / `commands` trước khi status của
 * server đang chọn đã tải xong và hasFeature() đúng; agent 0.9.0 chỉ hiện một dòng gợi ý cập nhật. */
import { $, esc, get } from './core.js';
import { hasFeature } from './agent.js';
import { fleetState } from './fleet.js';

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

export function initServers(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => { if (e.detail?.sub === 'servers') loadCards(ctx); });
  $('[data-pane=servers]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-calls-filter]');
    if (b) setFilter(ctx, b.dataset.callsFilter);
  });
}
