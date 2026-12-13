/* VPS Portal: nạp dữ liệu của mọi server cho các trang toàn bộ (Tổng quan, Cảnh báo, Job).
 * - Tối đa `limit` request cùng lúc (mặc định 3, PHP-FPM chỉ có pm.max_children = 5), status của mọi server trước,
 *   rồi mới tới apps / alerts / jobs / backups; server mất kết nối không bị hỏi thêm.
 * - Lần nạp cũ không ghi đè lần nạp mới (số thứ tự `seq`).
 * - Không đụng localStorage hay DOM khi import: chạy được dưới node để test. */
import { esc, fmtDur, get, tag } from './core.js';

/** Bộ giới hạn: limit(fn) chạy fn khi còn chỗ (tối đa n việc cùng lúc, đúng thứ tự xếp hàng), trả Promise kết quả của fn. */
export function createLimiter(n) {
  const max = Math.max(1, Math.floor(n) || 1);
  let active = 0;
  const queue = [];
  const next = () => {
    while (active < max && queue.length) {
      const job = queue.shift();
      active++;
      Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { active--; next(); });
    }
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

/* ---------- mức màu và thanh phần trăm ---------- */
/** '' dưới 70%, 'warn' từ 70%, 'bad' từ 85% (đặc tả: xanh / cam / đỏ). */
export function barLevel(p) {
  const v = Number(p);
  return v >= 85 ? 'bad' : v >= 70 ? 'warn' : '';
}

/** Thanh phần trăm bằng SVG: độ rộng nằm ở thuộc tính width của rect, không dùng thuộc tính style. */
export function barSvg(p, label = '') {
  const raw = Number(p);
  const v = Number.isFinite(raw) ? Math.min(100, Math.max(0, Math.round(raw))) : 0;
  const lv = barLevel(v);
  return `<svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label="${esc((label ? label + ' ' : '') + v + '%')}">`
    + '<rect class="track" x="0" y="0" width="100" height="8"></rect>'
    + `<rect class="fill${lv ? ' ' + lv : ''}" x="0" y="0" width="${v}" height="8"></rect></svg>`;
}

/* ---------- trạng thái của cả đội server ---------- */
const state = {};          // id server → bản ghi { id, live, status, error, conn, apps, alerts, jobs, backups, err }
const limiters = new Map(); // limit → bộ giới hạn dùng chung, để hai lần nạp chồng nhau vẫn không vượt giới hạn
let seq = 0;
let lastServers = [];
let lastStart = 0;
let running = 0;
let timer = null;

const limiterFor = (n) => { if (!limiters.has(n)) limiters.set(n, createLimiter(n)); return limiters.get(n); };
const notify = (id) => document.dispatchEvent(new CustomEvent('vps:fleet', { detail: id }));

/** Bản ghi hiện có của mọi server (đối tượng sống, không sao chép). */
export const fleetState = () => state;
/** Mili giây kể từ lần bắt đầu nạp gần nhất (Infinity: chưa nạp lần nào). */
export const fleetAge = () => (lastStart ? Date.now() - lastStart : Infinity);

const PARTS = [['apps', 'apps'], ['alerts', 'alerts'], ['jobs', 'jobs'], ['backups', 'backups']];

/** Nạp một server theo đúng thứ tự: status, và chỉ khi status ok mới tới apps / alerts / jobs / backups. */
function loadOne(srv, mySeq, lim, queued) {
  const q = '&id=' + encodeURIComponent(srv.id);
  const stale = () => mySeq !== seq;
  const call = (part) => lim(() => (stale() ? { stale: true } : get(part, q))).catch((e) => ({ ok: false, error: e.message }));
  return (queued ?? call('status')).then((r) => {
    if (stale() || r.stale) return null;
    const rec = state[srv.id] || (state[srv.id] = { id: srv.id, err: {} });
    if (!r.ok) {
      // không kết nối được: giữ số liệu lưu của lần đo trước, không hỏi thêm gì
      Object.assign(rec, { live: false, status: r.cached || null, error: r.error || 'lỗi', conn: r.conn ?? false });
      notify(srv.id);
      return null;
    }
    Object.assign(rec, { live: true, status: r, error: null, conn: true });
    notify(srv.id);
    return Promise.all(PARTS.map(([key, part]) => call(part).then((p) => {
      if (stale() || p.stale) return;
      if (p.ok) {
        rec[key] = key === 'apps' ? p.apps : key === 'jobs' ? p.jobs : p;
        delete rec.err[key];
      } else rec.err[key] = p.error || 'lỗi';
      notify(srv.id);
    })));
  });
}

/** Nạp lại mọi server. Lần gọi sau làm lần trước thành cũ: kết quả muộn của lần trước bị bỏ. */
export function loadFleet(servers, { limit = 3 } = {}) {
  const mySeq = ++seq;
  lastServers = servers;
  lastStart = Date.now();
  running++;
  const lim = limiterFor(limit);
  for (const id of Object.keys(state)) if (!servers.some((s) => s.id === id)) delete state[id];
  // xếp hàng status của mọi server trước khi bất kỳ request thứ hai nào được xếp
  const queued = servers.map((s) => lim(() => (mySeq !== seq ? { stale: true } : get('status', '&id=' + encodeURIComponent(s.id)))).catch((e) => ({ ok: false, error: e.message, conn: false })));
  return Promise.all(servers.map((s, i) => loadOne(s, mySeq, lim, queued[i]))).finally(() => { running--; });
}

/** Nạp lại một server (sau khi thử kết nối lại, job xong) mà không làm lần nạp toàn bộ đang chạy thành cũ. */
export function reloadServer(id) {
  const srv = lastServers.find((s) => s.id === id);
  if (!srv) return Promise.resolve();
  return loadOne(srv, seq, limiterFor(3));
}

/** Tự nạp lại mỗi 30 giây, chỉ khi isVisible() đúng và tab không bị ẩn, và lần nạp trước đã xong. Gọi nhiều lần chỉ tạo một bộ đếm. */
export function startFleetTimer(isVisible) {
  if (timer) return;
  timer = setInterval(() => {
    if (document.hidden || running || !lastServers.length || !isVisible()) return;
    loadFleet(lastServers);
  }, 30000);
}

/* ---------- Job: dùng chung cho Tổng quan và trang Job ---------- */
/** Mọi job của mọi server, mới nhất trước: [{ srv: {id, name}, j }]. */
export function allJobs(st, servers) {
  const out = [];
  for (const s of servers) for (const j of st[s.id]?.jobs || []) out.push({ srv: s, j });
  return out.sort((a, b) => b.j.start - a.j.start);
}

/** "2 phút 5 giây" cho khoảng ngắn, còn lại theo fmtDur. */
export function spanText(sec) {
  const s = Math.max(0, Math.round(sec));
  return s < 60 ? `${s} giây` : s < 3600 ? `${Math.floor(s / 60)} phút ${s % 60} giây` : fmtDur(s);
}

const JOB_TAG = { running: ['acc', 'đang chạy'], done: ['ok', 'xong'], failed: ['bad', 'lỗi'], lost: ['bad', 'bị dừng giữa chừng'] };
export const jobTag = (state_) => (JOB_TAG[state_] ? tag(...JOB_TAG[state_]) : tag('', String(state_ ?? '')));

/** Thanh chạy không xác định + thời gian đã chạy (D-07: không bịa phần trăm). */
export const indeterminate = (j, now) => `<span class="bar indet" role="progressbar" aria-label="Đang chạy"></span><span class="muted small">đã chạy ${esc(spanText(now - j.start))}</span>`;
