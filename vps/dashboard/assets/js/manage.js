/* VPS Portal: trang của một server — dịch vụ (thao tác, log), cài phần mềm, kiểm kê, job; console + khay việc. */
import { $, $$, ago, ask, esc, fmtBytes, get, post, svcLabel, svcLevel, tag, toast, toastResult } from './core.js';
import { icon } from './icons.js';
import { PAGES } from './router.js';
import { LEFTOVER_LABEL, askDelete, askPurge, askRestore, askTrash, canDelete, canTrash, deleteParams, oldAgent, purgeParams } from './leftovers.js';

let ctx = null;          // { cur(), status(), reload() } do app.js cung cấp
let sub = 'overview';
let inv = null;
let left = null;         // { srv, r, t }: kết quả ?part=leftovers và ?part=trash của server đang chọn
let leftSeq = 0;         // chỉ lần tải mới nhất được vẽ
const leftoverJobs = new Set();   // job dọn / khôi phục / xoá do trang này bắt đầu: xong thì tải lại cả hai danh sách

const PHP_VERSIONS = ['7.4', '8.0', '8.1', '8.2', '8.3', '8.4'];
const PHP_EXT = ['mbstring', 'xml', 'curl', 'zip', 'mysql', 'pgsql', 'sqlite3', 'gd', 'intl', 'bcmath', 'opcache', 'redis',
  'imagick', 'soap', 'ldap', 'memcached', 'mongodb', 'xdebug', 'gmp', 'readline', 'igbinary'];
const PG_VERSIONS = ['14', '15', '16', '17'];
const NODE_MAJORS = ['18', '20', '22', '24'];
// dịch vụ mà restart/stop làm site đang chạy gián đoạn
const DISRUPT = /^(nginx|php.*-fpm|mysql|mariadb|postgresql@.*|redis-server|supervisor)\.service$/;

/* ---------- tab con ---------- */
export const SUBS = PAGES;
/** Mở một trang (toàn bộ hoặc của server đang chọn); các module nghe sự kiện vps:sub để tải dữ liệu của mình. */
export function showSub(name, app = null, tab = null) {
  sub = SUBS.includes(name) ? name : 'overview';
  $$('#sidebar [data-page]').forEach((a) => {
    // "Git & deploy" sáng khi đang xem một app cụ thể (D-05 mở app xem gần nhất)
    const on = a.dataset.page === sub || (a.dataset.page === 'git' && sub === 'app');
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  $$('#tab-server [data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== sub));
  if (sub === 'install') renderInstall();
  if (sub === 'security') { if (!inv) loadInventory(); if (!left) loadLeftovers(); }
  if (sub === 'jobs') loadJobs();
  document.dispatchEvent(new CustomEvent('vps:sub', { detail: { sub, app, tab } }));
}
export const currentSub = () => sub;
export function resetServer() { inv = null; left = null; }

/* ---------- console + khay việc ----------
 * Mỗi việc dài (job VPS, chuỗi deploy) là một mục trong khay góc dưới: giữ log + trạng thái,
 * vẫn theo dõi khi đã đóng cửa sổ console hay sang trang / server khác. Bấm mục để mở lại log. */
const tray = new Map();   // key → { key, title, srv, extra, state: running|done|failed, text, status, t0, t1, timer }
let shown = null;         // key của việc đang hiện trong #con (null: console dùng cho việc khác, vd xem log)
let trayOpenUi = true;

export function openCon(title, extra = '', key = null) {
  shown = key;
  $('#con-title').textContent = title;
  $('#con-extra').innerHTML = extra;
  $('#con-out').textContent = '';
  $('#con-status').textContent = '';
  const d = $('#con');
  if (!d.open) d.showModal();
}
$('#con-close').addEventListener('click', () => $('#con').close());
$('#con').addEventListener('close', () => { shown = null; });

/** srv: server của việc này (chụp lúc bấm). Không truyền thì lấy server đang chọn. */
export function trayAdd(title, key = 'c' + Date.now(), extra = '', srv = ctx?.cur()) {
  tray.set(key, { key, title, srv, extra, state: 'running', text: '', status: tag('acc', 'đang chạy…'), t0: Date.now() });
  trayOpenUi = true;
  renderTray();
  return key;
}
export function trayAppend(key, t) {
  const it = tray.get(key);
  if (!it || !t) return;
  it.text += t;
  if (shown !== key) return;
  const pre = $('#con-out');
  const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
  pre.textContent += t;
  if (atBottom) pre.scrollTop = pre.scrollHeight;
}
/** Cập nhật dòng trạng thái; state = 'done' | 'failed' khi việc kết thúc. */
export function trayStatus(key, html, state = null) {
  const it = tray.get(key);
  if (!it) return;
  it.status = html;
  if (shown === key) $('#con-status').innerHTML = html;
  if (state && it.state === 'running') {
    it.state = state;
    it.t1 = Date.now();
    if (shown !== key) toast((state === 'done' ? 'Xong: ' : 'Lỗi: ') + it.title, state === 'done' ? 'ok' : 'bad');
  }
  renderTray();
}
export function trayOpen(key) {
  const it = tray.get(key);
  if (!it) return;
  openCon(it.title, it.extra, key);
  const pre = $('#con-out');
  pre.textContent = it.text;
  pre.scrollTop = pre.scrollHeight;
  $('#con-status').innerHTML = it.status;
}
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} giây` : `${Math.floor(s / 60)} phút ${s % 60} giây`; };
function renderTray() {
  let box = $('#tray');
  if (!box) {
    box = document.createElement('aside');
    box.id = 'tray';
    box.className = 'tray';
    box.setAttribute('aria-label', 'Việc chạy nền');
    document.body.appendChild(box);
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tray === 'toggle') { trayOpenUi = !trayOpenUi; renderTray(); }
      else if (b.dataset.tray === 'clear') { for (const [k, it] of tray) if (it.state !== 'running') tray.delete(k); renderTray(); }
      else if (b.dataset.dismiss) { tray.delete(b.dataset.dismiss); renderTray(); }
      else if (b.dataset.open) trayOpen(b.dataset.open);
    });
  }
  const list = [...tray.values()].reverse();
  box.hidden = !list.length;
  if (!list.length) return;
  const run = list.filter((x) => x.state === 'running').length;
  const fail = list.filter((x) => x.state === 'failed').length;
  const stateIcon = (x) => (x.state === 'running' ? '<span class="spin" aria-hidden="true"></span>' : tag(x.state === 'done' ? 'ok' : 'bad', ''));
  box.className = 'tray' + (trayOpenUi ? ' open' : '');
  box.innerHTML = `<button type="button" class="tray-head" data-tray="toggle" aria-expanded="${trayOpenUi}">
      ${run ? '<span class="spin" aria-hidden="true"></span>' : tag(fail ? 'bad' : 'ok', '')}
      <span>${run ? `${run} việc đang chạy` : fail ? `${fail} việc lỗi` : 'Việc đã xong'}</span>
      <span class="muted small">${list.length}</span>${icon('chevron-down', 'chev')}</button>
    ${trayOpenUi ? `<ul class="tray-list">${list.map((x) => `<li class="${x.state}">
        <button type="button" class="tray-item" data-open="${esc(x.key)}">${stateIcon(x)}
          <span class="tray-t"><span class="tray-title">${esc(x.title)}</span>
          <span class="muted small">${x.state === 'running' ? 'đã chạy ' + dur(Date.now() - x.t0) : (x.state === 'done' ? 'xong' : 'lỗi') + ' · ' + dur(x.t1 - x.t0)}</span></span></button>
        ${x.state !== 'running' ? `<button type="button" class="sm icon tray-x" data-dismiss="${esc(x.key)}" aria-label="Bỏ khỏi khay: ${esc(x.title)}">×</button>` : ''}</li>`).join('')}</ul>
      ${list.length > run ? '<div class="tray-foot"><button type="button" class="linkbtn" data-tray="clear">Bỏ các việc đã xong</button></div>' : ''}` : ''}`;
}
setInterval(() => { if ([...tray.values()].some((x) => x.state === 'running') && trayOpenUi) renderTray(); }, 1000);

/** Theo dõi một job VPS (đưa vào khay). open=false: chỉ thêm vào khay, không mở console.
 *  srv: server đã bắt đầu job (chụp lúc bấm); không truyền thì lấy server đang chọn. */
export function followJob(job, title, open = true, srv = null) {
  const key = 'j:' + job;
  if (tray.has(key)) { if (open) trayOpen(key); return; }
  trayAdd(title, key, '<div class="muted small">Job chạy trên VPS (systemd). Đóng cửa sổ này không dừng job; theo dõi ở khay việc góc dưới.</div>', srv ?? ctx?.cur());
  const it = tray.get(key);
  if (open) trayOpen(key);
  const id = it.srv;
  let off = 0, busy = false, fails = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const j = await get('job', `&id=${encodeURIComponent(id)}&job=${encodeURIComponent(job)}&off=${off}`);
      if (!j.ok) throw new Error(j.error || 'lỗi');
      if (fails >= 3) trayStatus(key, tag('acc', 'đang chạy…'));
      fails = 0;
      if (j.text) { trayAppend(key, j.text); off = j.offset; }
      if (j.state !== 'running' && !j.text) {
        clearInterval(it.timer);
        const ok = j.state === 'done';
        trayStatus(key, ok ? tag('ok', 'hoàn tất') : j.state === 'lost' ? tag('bad', 'job bị dừng giữa chừng (không có mã thoát)') : tag('bad', `lỗi (mã ${j.code})`), ok ? 'done' : 'failed');
        if (id === ctx.cur()) {
          ctx.reload();
          if (sub === 'jobs') loadJobs();
          document.dispatchEvent(new CustomEvent('vps:job-done', { detail: { job, ok } }));
        }
      }
    } catch (e) {
      if (++fails === 3) trayStatus(key, tag('warn', 'mất kết nối, đang thử lại… (job vẫn chạy trên VPS)'));
    } finally { busy = false; }
  };
  tick();
  it.timer = setInterval(tick, 1500);
}
/** Job đang chạy trên VPS (vd bắt đầu từ lần mở trang trước / từ GitHub) mà khay chưa có: theo dõi luôn. */
export function adoptRunning(jobs) {
  for (const j of jobs || []) if (j.state === 'running' && !tray.has('j:' + j.id)) followJob(j.id, j.title, false);
}

async function startJob(kind, params = [], confirmMsg = '', srv = ctx.cur()) {
  // srv mặc định chụp ngay lúc gọi, trước await ask(): người dùng có thể đổi server trong lúc hộp xác nhận đang mở
  if (confirmMsg && !(await ask(confirmMsg))) return;
  const r = await post('job', { id: srv, kind, params });
  if (!r.ok) { toastResult(r); return; }
  followJob(r.job, r.title, true, srv);
}

/* ---------- log ---------- */
async function showLogs(kind, name, title) {
  openCon(title, `<div class="actions" style="margin-bottom:8px">
      <select id="log-n"><option>100</option><option selected>300</option><option>1000</option><option>2000</option></select>
      <button type="button" class="sm" id="log-reload">Tải lại</button></div>`);
  const load = async () => {
    $('#con-status').textContent = 'đang tải…';
    const r = await get('logs', `&id=${encodeURIComponent(ctx.cur())}&kind=${kind}&name=${encodeURIComponent(name)}&n=${$('#log-n').value}`).catch((e) => ({ ok: false, error: e.message }));
    const pre = $('#con-out');
    pre.textContent = r.ok ? (r.text || '(trống)') : '';
    pre.scrollTop = pre.scrollHeight;
    $('#con-status').innerHTML = r.ok ? `<span class="mono small">${esc(r.source)}</span>` : `<span class="err">${esc(r.error)}</span>`;
  };
  $('#log-reload').onclick = load;
  $('#log-n').onchange = load;
  load();
}

/* ---------- thao tác trên bảng dịch vụ (hàng do app.js vẽ) ---------- */
export function serviceActions(s) {
  const u = s.unit, name = u.replace(/\.service$/, '');
  const b = (act, label, cls = 'sm') => `<button type="button" class="${cls}" data-svc="${act}" data-unit="${esc(u)}">${label}</button>`;
  const on = s.active === 'active';
  const reloadable = on && !['mysql.service', 'redis-server.service', 'ufw.service'].includes(u);
  const main = on ? (reloadable ? b('reload', 'Reload') : '') : b('start', 'Chạy', 'sm primary');
  const more = [];
  if (on && u !== 'ssh.service') more.push(b('restart', 'Restart…', ''));
  if (s.enabled === 'disabled') more.push(b('enable', 'Tự chạy khi khởi động máy', ''));
  if (on && u !== 'ssh.service') more.push(b('stop', 'Dừng…', 'danger'));
  return `<div class="actions nowrap">${main}<button type="button" class="sm" data-log-unit="${esc(u)}">Log</button>
    ${more.length ? `<details class="menu rowmenu"><summary class="btn sm icon" aria-label="Thao tác khác với ${esc(name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></svg></summary>
      <div class="menu-pop narrow"><div class="menu-actions">${more.join('')}</div></div></details>` : ''}</div>`;
}

async function svcAction(action, unit) {
  const srv = ctx.cur();      // chụp trước await ask()
  const name = unit.replace(/\.service$/, '');
  const hit = DISRUPT.test(unit);
  if (action === 'stop') {
    if (!(await ask({ title: `Dừng ${name}?`, danger: true, ok: 'Dừng',
      body: hit ? `Các site đang dùng ${name} sẽ ngừng hoạt động cho tới khi chạy lại.` : `${name} sẽ ngừng cho tới khi bấm Chạy (hoặc máy khởi động lại, nếu đang để tự chạy).`,
      impact: hit ? ['Site trả lỗi ngay khi dừng', 'Cảnh báo Telegram "dịch vụ dừng" sẽ được gửi'] : [] }))) return;
  } else if (action === 'restart' && hit) {
    const soft = unit.startsWith('nginx') || unit.includes('fpm');
    if (!(await ask({ title: `Restart ${name}?`, danger: true, ok: 'Restart',
      body: `Site đang dùng ${name} sẽ gián đoạn vài giây.${soft ? '\nThường chỉ cần Reload (nạp lại cấu hình, không gián đoạn).' : ''}`,
      impact: ['Request đang xử lý có thể bị cắt', ...(unit.startsWith('mysql') || unit.startsWith('mariadb') ? ['Kết nối database của app bị ngắt, app tự kết nối lại'] : [])] }))) return;
  }
  const r = await post('svc', { id: srv, action, unit });
  toastResult(r);
  if (srv === ctx.cur()) ctx.reload();
}

/* ---------- trang Cài phần mềm ---------- */
const row = (title, sub, btns = '') => `<li class="row"><div class="row-main"><div class="row-title">${title}</div>${sub ? `<div class="muted small wrap">${sub}</div>` : ''}</div>${btns ? `<div class="actions">${btns}</div>` : '<span></span>'}</li>`;
const ver = (x) => (x ? `<span class="mono">${esc(x)}</span>` : '<span class="muted">chưa cài</span>');
const pick = (id, label, list, def) => `<select id="${id}" aria-label="${label}">${list.map((x) => `<option${x === def ? ' selected' : ''}>${x}</option>`).join('')}</select>`;
function renderInstall() {
  const d = ctx.status();
  if (!d) { $('#c-i-php').innerHTML = '<h2>Web &amp; PHP</h2><div class="muted">Chưa có trạng thái server.</div>'; return; }
  const v = d.versions, x = d.security;
  const php = v.php_fpm || [];
  const phpNew = PHP_VERSIONS.filter((k) => !php.includes(k));
  $('#c-i-php').innerHTML = `<h2>Web &amp; PHP</h2><ul class="rows">
    ${row('nginx', ver(v.nginx), '<button type="button" class="sm" data-log-unit="nginx.service">Log</button>')}
    ${php.map((k) => row(`PHP ${esc(k)}`, 'FPM + CLI', `<button type="button" class="sm" data-job="php-ext" data-ver="${esc(k)}">Extension…</button>
      <button type="button" class="sm" data-job="php-tune" data-ver="${esc(k)}" title="pool www: pm=ondemand, opcache 64MB, memory_limit 256M; reload không gián đoạn">Tối ưu RAM</button>
      <button type="button" class="sm" data-log-unit="php${esc(k)}-fpm.service">Log</button>`)).join('')}
    ${phpNew.length ? row('Thêm phiên bản PHP', 'PPA ondrej/php, chỉ FPM + CLI (không kéo Apache). Không ảnh hưởng site đang chạy.',
      `${pick('i-php-ver', 'Phiên bản PHP', phpNew, '8.3')}<button type="button" class="sm" data-job="php-install">Cài</button>`) : ''}
  </ul><p class="note">Pool www chạy kiểu ondemand: không tốn RAM khi rảnh.</p>`;

  const pg = v.postgresql || [];
  const pgNew = PG_VERSIONS.filter((k) => !pg.includes(k));
  $('#c-i-db').innerHTML = `<h2>Database &amp; cache</h2><ul class="rows">
    ${row(v.mariadb ? 'MariaDB' : 'MySQL', ver(v.mysql) + (v.mysql ? ' · chỉ ghi file cấu hình, không tự restart' : ''),
      v.mysql ? '<button type="button" class="sm" data-job="mysql-tune" title="performance_schema OFF, buffer pool 128M, max_connections 40">Cấu hình cho 2GB</button>' : '')}
    ${row('PostgreSQL', pg.length ? pg.map((k) => tag('acc', k)).join('') : ver(null),
      pgNew.length ? `${pick('i-pg-ver', 'Phiên bản PostgreSQL', pgNew, '16')}<button type="button" class="sm" data-job="pg-install">Cài</button>` : '')}
    ${row('Redis', ver(v.redis), v.redis ? '' : '<button type="button" class="sm" data-job="redis-install">Cài</button>')}
  </ul><p class="note">Cài mới có giới hạn RAM sẵn (PostgreSQL shared_buffers 64MB, Redis maxmemory 64MB), chỉ nghe localhost. Restart MySQL ở trang Dịch vụ khi tiện.</p>`;

  const node = v.node || [];
  $('#c-i-runtime').innerHTML = `<h2>Node &amp; Python</h2><ul class="rows">
    ${row('Node trong /opt/node', node.length ? node.map((k) => tag('acc', k)).join('') : '<span class="muted">chưa có</span>',
      `${pick('i-node-ver', 'Phiên bản Node', NODE_MAJORS, '22')}<button type="button" class="sm" data-job="node-install">Cài</button>`)}
    ${row('Node hệ thống', ver(v.node_system))}
    ${row('Python', ver(v.python3))}
    ${row('uv', ver(v.uv) + ' · quản lý phiên bản Python + virtualenv cho app', `<button type="button" class="sm" data-job="uv-install">${v.uv ? 'Cập nhật' : 'Cài'}</button>`)}
  </ul><p class="note">Node tải bản chính thức từ nodejs.org (kiểm tra SHA256), mỗi app chọn bản riêng; không đụng Node hệ thống.</p>`;

  const f2b = d.services.find((k) => k.unit === 'fail2ban.service');
  $('#c-i-system').innerHTML = `<h2>Hệ thống</h2><ul class="rows">
    ${row('fail2ban', (f2b?.active === 'active' ? tag('ok', 'đang chạy') : tag('warn', f2b ? 'chưa chạy' : 'chưa cài')) + ` chặn IP dò mật khẩu SSH (cổng ${esc(x.ssh_port)})`,
      f2b?.active === 'active' ? '' : `<button type="button" class="sm" data-job="fail2ban-install">${f2b ? 'Cấu hình + bật' : 'Cài'}</button>`)}
    ${row('Swap', d.mem.swap_total ? fmtBytes(d.mem.swap_total) : tag('warn', 'chưa có'), '<button type="button" class="sm" data-job="swappiness" title="Ưu tiên giữ dữ liệu trong RAM, chỉ dùng swap khi thật cần">Đặt swappiness 10</button>')}
    ${row('Gói apt', (x.updates != null ? `${x.updates} gói chờ cập nhật${x.security_updates ? ` · ${tag('warn', x.security_updates + ' bảo mật')}` : ''}` : 'chưa kiểm tra')
      + (x.reboot_required ? ' ' + tag('warn', 'cần khởi động lại') : ''), '<button type="button" class="sm" data-job="apt-update">Kiểm tra cập nhật</button>')}
    ${row('git', ver(v.git))}
    ${row('certbot', ver(v.certbot))}
  </ul>`;
}

function phpExtDialog(ver) {
  const srv = ctx.cur();
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform">
    <div class="head"><b>PHP ${esc(ver)}: cài extension</b></div>
    <div class="extgrid">${PHP_EXT.map((e) => `<label><input type="checkbox" name="e" value="${e}"> ${e}</label>`).join('')}</div>
    <div class="muted small">Đã cài thì apt bỏ qua. Xong sẽ reload php${esc(ver)}-fpm (không gián đoạn).</div>
    <div class="actions" style="justify-content:flex-end"><button value="cancel" formnovalidate>Hủy</button><button value="ok" class="primary">Cài</button></div>
  </form>`;
  d.showModal();
  d.addEventListener('close', () => {
    if (d.returnValue !== 'ok') return;
    const ext = [...d.querySelectorAll('input[name=e]:checked')].map((i) => i.value);
    if (ext.length) startJob('php-ext', [ver, ...ext], '', srv);
  }, { once: true });
}

/* ---------- tab Kiểm kê ---------- */
async function loadInventory() {
  const id = ctx.cur();
  $('#c-inv').innerHTML = '<div class="muted">đang kiểm kê (nginx -T, supervisor, MySQL…)</div>';
  const r = await get('inventory', '&id=' + encodeURIComponent(id)).catch((e) => ({ ok: false, error: e.message }));
  if (id !== ctx.cur()) return;
  inv = r.ok ? r : r.cached;
  renderInventory(r.ok ? null : r.error);
  const a = await get('audit', '&id=' + encodeURIComponent(id)).catch((e) => ({ ok: false, error: e.message }));
  if (id === ctx.cur()) renderAudit(a);
}

/* ---------- Còn sót sau khi chuyển (D-03) ---------- */
const LEFT_TITLE = '<h2>Còn sót sau khi chuyển</h2>';
async function loadLeftovers() {
  const box = $('#c-left');
  if (!box) return;
  const srv = ctx.cur();      // chụp trước await: chọn server khác trong lúc đo thì bỏ kết quả
  const seq = ++leftSeq;
  box.innerHTML = LEFT_TITLE + '<div class="muted">đang tìm đồ còn sót (đo dung lượng thư mục cũ có thể mất vài chục giây)…</div>';
  const fail = (e) => ({ ok: false, error: e.message });
  const id = '&id=' + encodeURIComponent(srv);
  const [r, t] = await Promise.all([get('leftovers', id).catch(fail), get('trash', id).catch(fail)]);
  if (srv !== ctx.cur() || seq !== leftSeq) return;
  left = { srv, r, t };
  renderLeftovers(r, t, srv);
}

/** Một dòng đồ còn sót. Mọi chuỗi từ agent (đường dẫn, chủ, refs, cảnh báo, lý do chặn) đi qua esc(). */
function leftoverRow(x) {
  const blocked = (x.blocks || []).length > 0;
  const lines = [
    `${fmtBytes(x.size)} · chủ ${esc(x.owner ?? 'không rõ')}${x.app ? ` · app <b>${esc(x.app)}</b>` : ''}`,
    ...(x.points_to || []).filter((p) => p !== x.path).map((p) => `Trỏ tới: <span class="mono">${esc(p)}</span>`),
    ...(x.refs || []).map((ref) => `Được nhắc tới: <span class="mono">${esc(ref)}</span>`),
    ...(x.warn ? [esc(x.warn)] : []),
    ...(x.blocks || []).map((b) => `<span class="err">${esc(b)}</span>`),
  ];
  // D-02: "Xoá ngay" thay cho nút thùng rác, chỉ khi thùng rác không đủ chỗ; mục vừa thùng rác chỉ có nút thùng rác
  const at = `data-left-type="${esc(x.type)}" data-left-id="${esc(x.id)}"`;
  let btn = '';
  if (canTrash(x)) btn = `<button type="button" class="sm" data-left-trash="1" ${at}>Chuyển vào thùng rác</button>`;
  else if (canDelete(x)) btn = `<button type="button" class="danger sm" data-left-delete="1" ${at}>Xoá ngay</button>`;
  if (!blocked && x.fits_trash === false) lines.push('<span class="muted">Thùng rác không đủ chỗ</span>');
  const title = `${tag('', LEFTOVER_LABEL[x.type] || x.type)} <span class="mono">${esc(x.path)}</span>${blocked ? ' ' + tag('bad', 'đang dùng') : ''}`;
  return row(title, lines.map((l) => `<div>${l}</div>`).join(''), btn);
}

/** Một mục trong thùng rác: loại, chỗ cũ, dung lượng, lúc dọn, còn mấy ngày, Khôi phục / Xoá ngay. */
function trashRow(x) {
  const days = x.expires_at ? Math.max(0, Math.ceil((x.expires_at * 1000 - Date.now()) / 864e5)) : null;
  const lines = [
    `${fmtBytes(x.size)} · dọn ${x.time ? esc(ago(x.time)) : 'không rõ lúc nào'} · ${days == null ? 'không rõ hạn' : days ? `còn ${days} ngày` : 'sắp bị xoá'}`,
    ...(x.app ? [`app <b>${esc(x.app)}</b>`] : []),
  ];
  const at = `data-tid="${esc(x.id)}"`;
  const btns = `<button type="button" class="sm" data-trash-restore="1" ${at}>Khôi phục</button>
    <button type="button" class="danger sm" data-trash-purge="1" ${at}>Xoá ngay</button>`;
  return row(`${tag('', LEFTOVER_LABEL[x.type] || x.type || 'Mục')} <span class="mono">${esc(x.original_path)}</span>`, lines.map((l) => `<div>${l}</div>`).join(''), btns);
}

function renderTrash(t) {
  if (!t.ok) return sec('Thùng rác', null, tag('bad', 'lỗi đọc'), `<div class="err">${esc(t.error || t.out || 'không tải được')}</div>`);
  const items = t.items || [];
  const used = items.reduce((n, x) => n + (x.archive_size || 0), 0);
  const info = `<p class="note">Giữ ${items.length} mục, chiếm ${fmtBytes(used)}; chỗ trống còn ${fmtBytes(t.free)}. Mục quá 7 ngày được dọn tự động.</p>`;
  return sec('Thùng rác', items.length, '', items.length ? `<ul class="rows">${items.map(trashRow).join('')}</ul>${info}` : '<div class="muted">Thùng rác trống.</div>', items.length > 0);
}

function renderLeftovers(r, t, srv) {
  const box = $('#c-left');
  if (!box || srv !== ctx.cur()) return;
  const head = `<div class="chart-head">${LEFT_TITLE}<button type="button" class="sm" id="left-reload">Tải lại</button></div>`;
  if (oldAgent(r) || oldAgent(t)) {
    box.innerHTML = head + '<div class="note">Agent trên server này chưa có lệnh dọn đồ còn sót. Cập nhật vpsctl bằng install-remote.sh (xem cảnh báo ở đầu trang).</div>';
    return;
  }
  const items = r.items || [];
  const leftHtml = !r.ok ? `<div class="err">${esc(r.error || r.out || 'không tải được')}</div>`
    : items.length ? `<ul class="rows">${items.map(leftoverRow).join('')}</ul>` : '<div class="muted">Không còn gì sót lại.</div>';
  box.innerHTML = head + sec('Còn sót', r.ok ? items.length : null, !r.ok ? tag('bad', 'lỗi đọc') : items.length ? tag('warn', `${items.length} mục`) : tag('ok', 'sạch'), leftHtml, !r.ok || items.length > 0)
    + renderTrash(t);
}

/** Gửi job trên server đã chụp lúc bấm, nhớ job để tải lại danh sách khi xong. */
async function leftJob(srv, job) {
  const r = await post('job', { id: srv, ...job });
  if (!r.ok) { toastResult(r); return; }
  leftoverJobs.add(r.job);
  followJob(r.job, r.title, true, srv);
}

const STALE = 'Danh sách đã đổi, bấm Tải lại rồi thử lại';
const leftItem = (type, id) => (left?.r?.items || []).find((x) => x.type === type && x.id === id);
const trashItem = (tid) => (left?.t?.items || []).find((x) => x.id === tid);

/** Chuyển vào thùng rác: hộp xác nhận liệt kê đúng những gì sẽ chuyển, rồi job leftover-trash. */
async function leftTrash(type, id) {
  const srv = ctx.cur();      // chụp trước await ask()
  const item = leftItem(type, id);
  if (!item) { toast(STALE, 'warn'); return; }
  if (!(await ask(askTrash(item, fmtBytes)))) return;
  await leftJob(srv, { kind: 'leftover-trash', params: [type, id] });
}

/** Xoá ngay một mục còn sót (thùng rác không đủ chỗ): gõ tên rồi job leftover-delete [loại, id, tên]; agent kiểm lại tên và điều kiện. */
async function leftDelete(type, id) {
  const srv = ctx.cur();
  const item = leftItem(type, id);
  const params = item && canDelete(item) ? deleteParams(item) : null;
  if (!params) { toast(STALE, 'warn'); return; }
  if (!(await ask(askDelete(item, fmtBytes)))) return;
  await leftJob(srv, { kind: 'leftover-delete', params });
}

async function trashRestore(tid) {
  const srv = ctx.cur();
  const entry = trashItem(tid);
  if (!entry) { toast(STALE, 'warn'); return; }
  if (!(await ask(askRestore(entry, fmtBytes)))) return;
  await leftJob(srv, { kind: 'trash-restore', params: [entry.id] });
}

async function trashPurge(tid) {
  const srv = ctx.cur();
  const entry = trashItem(tid);
  const params = entry ? purgeParams(entry) : null;
  if (!params) { toast(STALE, 'warn'); return; }
  if (!(await ask(askPurge(entry, fmtBytes)))) return;
  await leftJob(srv, { kind: 'trash-purge', params });
}

/* nhóm thu gọn: tiêu đề + số lượng + trạng thái; mở sẵn khi có điều cần xem */
const sec = (title, count, status, html, open = false) => `<details class="sec"${open ? ' open' : ''}><summary>${icon('chevron-down', 'sec-chev')}<span class="sec-t">${title}</span>${count != null ? `<span class="muted small">${count}</span>` : ''}<span class="sec-s">${status || ''}</span></summary><div class="sec-b">${html}</div></details>`;
function renderAudit(a) {
  const box = $('#c-audit');
  if (!box) return;
  if (!a.ok) { box.innerHTML = `<h2>Kiểm tra bất thường</h2><div class="err">${esc(a.error)}</div>`; return; }
  const when = (t) => new Date(t * 1000).toLocaleString('vi-VN');
  const high = a.suspicious.filter((x) => x.level === 'high').length;
  const nopw = a.users.filter((u) => u.password === 'KHÔNG mật khẩu').length;
  box.innerHTML = `<div class="chart-head"><h2>Kiểm tra bất thường</h2><span class="muted small">chỉ đọc</span></div>
    ${sec('Tiến trình lạ', a.suspicious.length, a.suspicious.length ? tag(high ? 'bad' : 'warn', high ? `${high} mức cao` : 'mức thấp') : tag('ok', 'không thấy'), a.suspicious.length ? `<div class="scroll"><table><tr><th>Mức</th><th>Tiến trình</th><th>Lý do</th><th>Bắt đầu</th><th>Cổng</th></tr>
      ${a.suspicious.map((x) => `<tr><td>${x.level === 'high' ? tag('bad', 'cao') : tag('', 'thấp', 'Thường do gói vừa nâng cấp: tiến trình cũ vẫn chạy file đã bị thay')}</td>
        <td class="mono small"><b>${esc(x.user)}</b> pid ${x.pid}<div>${esc(x.exe)}</div><div class="muted">${esc(x.argv)}</div><div class="muted">cha: ${esc(x.parent || '?')}</div></td>
        <td class="small">${x.reasons.map(esc).join('<br>')}</td><td class="small">${when(x.started)}</td>
        <td class="mono small">${x.ports.map((p) => esc(p.port + ' ' + p.addr)).join('<br>') || '–'}</td></tr>`).join('')}</table></div>`
      : '<div class="muted">Không có tiến trình nào chạy từ /tmp, file đã xóa, tên giả… </div>', !!high)}
    ${sec('User', a.users.length, nopw ? tag('bad', nopw + ' user không mật khẩu') : '', `<div class="scroll"><table><tr><th>User</th><th>Đăng nhập</th><th>sudo</th><th>Mật khẩu</th><th class="num">Key</th><th>Lần cuối</th><th>Đang chạy</th></tr>
      ${a.users.map((u) => `<tr><td><b>${esc(u.user)}</b> <span class="muted small">uid ${u.uid}</span><div class="mono small muted">${esc(u.home)}</div></td>
        <td>${u.login ? esc(u.shell) : '<span class="muted">không</span>'}</td><td>${u.sudo ? tag('warn', 'có') : '–'}</td>
        <td>${tag(u.password === 'KHÔNG mật khẩu' ? 'bad' : '', u.password)}</td><td class="num">${u.keys}</td>
        <td class="small">${esc(u.lastlog || '')}</td><td class="mono small">${(u.proc_names || []).map(esc).join('<br>')}</td></tr>`).join('')}</table></div>`, !!nopw)}
    ${sec('sudoers', a.sudoers.length, '', `<pre class="log">${a.sudoers.map((x) => esc(x.file + ': ' + x.line)).join('\n')}</pre>`)}
    ${sec('Đăng nhập SSH thành công (14 ngày)', a.logins.length, tag(a.failed_logins_24h > 20 ? 'warn' : '', a.failed_logins_24h + ' lần sai trong 24 giờ'),
      `<pre class="log">${a.logins.map(esc).join('\n') || '(không có)'}</pre>`)}`;
}

function renderInventory(err) {
  const box = $('#c-inv');
  if (!inv) { box.innerHTML = `<h2>Kiểm kê</h2><div class="err">${esc(err || 'không có dữ liệu')}</div>`; return; }
  const n = inv.nginx, p = inv.panel;
  const panelHits = p.units.length + p.procs.length + p.paths.length + p.users.length;
  const days = (c) => (c.expires ? Math.round((c.expires * 1000 - Date.now()) / 864e5) : null);
  const minDays = Math.min(...inv.certs.map(days).filter((x) => x != null), 999);
  const tbl = (head, rows) => `<div class="scroll"><table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows}</table></div>`;
  const none = '<div class="muted">không có</div>';
  const stUnit = (x) => tag(x.active === 'active' ? 'ok' : x.active === 'failed' ? 'bad' : '', x.active ? (x.active === 'active' ? 'đang chạy' : x.active === 'inactive' ? 'không chạy' : x.active) : 'không rõ');
  box.innerHTML = `<div class="chart-head"><h2>Kiểm kê server</h2><div class="actions">
      ${err ? `<span class="err small">${esc(err)} (đang hiện bản lưu)</span>` : `<span class="muted small">${inv.time ? 'lúc ' + esc(ago(inv.time)) : ''}</span>`}
      <button type="button" class="sm" id="inv-reload">Kiểm kê lại</button></div></div>
    <p class="note" style="margin-top:0">Chỉ đọc. Danh sách những gì đang có trên máy, dùng để chuyển site sang VPS Portal trước khi gỡ FlashPanel.</p>
    ${sec('Panel khác trên máy', null, panelHits ? tag('warn', 'FlashPanel / panel khác') : tag('ok', 'không thấy'), panelHits ? `<div class="kv">
      <div>Unit systemd</div><div class="mono small">${p.units.map(esc).join(', ') || '–'}</div>
      <div>Tiến trình</div><div class="small">${p.procs.map((x) => `<div class="mono">${esc(x.user)} · ${fmtBytes(x.rss)} · ${esc(x.cmd)}</div>`).join('') || '–'}</div>
      <div>Thư mục</div><div class="mono small">${p.paths.map(esc).join(', ') || '–'}</div>
      <div>User</div><div class="mono small">${p.users.map(esc).join(', ') || '–'}</div>
      <div>Cổng</div><div class="mono small">${p.ports.map((x) => esc(x.port + '/' + x.proto + ' ' + x.addr)).join(', ') || '–'}</div></div>` : none, panelHits > 0)}
    ${sec('Site nginx', n.ok ? n.sites.length : '?', n.ok ? '' : tag('bad', 'lỗi đọc'), n.ok ? tbl(['Domain', 'Kiểu', 'Thư mục / đích', 'SSL', 'File'], n.sites.map((x) => `<tr><td>${x.server_name.map((dm) => `<div>${esc(dm)}</div>`).join('') || '<span class="muted">(mặc định)</span>'}</td>
        <td>${x.proxy_pass.length ? tag('acc', 'proxy') : x.fastcgi_pass.length ? tag('acc', 'PHP') : x.root ? tag('', 'tĩnh') : '–'}</td>
        <td class="mono small">${esc(x.root || '')}${x.proxy_pass.map((k) => `<div>→ ${esc(k)}</div>`).join('')}${x.fastcgi_pass.map((k) => `<div>fcgi ${esc(k)}</div>`).join('')}</td>
        <td>${x.ssl ? tag('ok', 'có') : '–'}</td><td class="mono small">${esc(x.file)}</td></tr>`).join('')) : `<div class="err">${esc(n.error)}</div>`)}
    ${sec("Chứng chỉ Let's Encrypt", inv.certs.length, inv.certs.length ? tag(minDays < 15 ? 'bad' : minDays < 30 ? 'warn' : 'ok', `gần hết hạn nhất: còn ${minDays} ngày`) : '', inv.certs.length ? inv.certs.map((c) => {
      const dd = days(c);
      return `<div class="row"><div class="row-main"><div class="row-title">${esc(c.name)}</div><div class="mono small muted">${c.domains.map(esc).join(', ')}</div></div>${tag(dd == null ? '' : dd < 15 ? 'bad' : dd < 30 ? 'warn' : 'ok', dd == null ? 'không rõ' : `còn ${dd} ngày`)}<span></span></div>`;
    }).join('') + (inv.certbot ? `<p class="note">Tự gia hạn: certbot.timer ${tag(inv.certbot.timer === 'active' ? 'ok' : 'warn', inv.certbot.timer === 'active' ? 'đang bật' : inv.certbot.timer || 'không rõ')}
        ${inv.certbot.renewal.map((c) => `<br><b>${esc(c.name)}</b>: authenticator <span class="mono">${esc(c.authenticator)}</span>, installer <span class="mono">${esc(c.installer || '–')}</span>`).join('')}</p>` : '') : none, minDays < 30)}
    ${sec('Unit systemd tự tạo', inv.units.length, '', inv.units.length ? tbl(['Unit', 'Trạng thái', 'Lệnh'], inv.units.map((x) => `<tr><td class="mono">${esc(x.unit)}</td><td>${stUnit(x)} <span class="muted small">${esc(x.enabled || '')}</span></td>
        <td class="mono small">${esc(x.exec || '')}${x.user ? ` <span class="muted">(${esc(x.user)})</span>` : ''}</td></tr>`).join('')) : none)}
    ${sec('Supervisor', inv.supervisor.length, '', inv.supervisor.length ? tbl(['Chương trình', 'Trạng thái', 'Lệnh', 'User'], inv.supervisor.map((x) => `<tr><td><b>${esc(x.name)}</b><div class="mono small muted">${esc(x.file)}</div></td><td>${tag(x.state === 'RUNNING' ? 'ok' : 'warn', x.state === 'RUNNING' ? 'đang chạy' : x.state || 'không rõ')}</td>
        <td class="mono small">${esc(x.command || '')}<div class="muted">${esc(x.directory || '')}</div></td><td>${esc(x.user || '')}</td></tr>`).join('')) : none)}
    ${sec('MySQL', inv.mysql.ok ? inv.mysql.databases.length + ' database' : null, inv.mysql.ok ? '' : tag('bad', 'lỗi đọc'), inv.mysql.ok ? tbl(['Database', '<span class="num">Bảng</span>', '<span class="num">Dung lượng</span>'],
        inv.mysql.databases.map((x) => `<tr><td class="mono">${esc(x.name)}</td><td class="num">${x.tables}</td><td class="num">${fmtBytes(x.size)}</td></tr>`).join(''))
      + `<p class="note">User: ${inv.mysql.users.map((u) => `<span class="mono">${esc(u.user)}@${esc(u.host)}</span>`).join(', ')}</p>` : `<div class="err">${esc(inv.mysql.error)}</div>`)}
    ${sec('Cron', inv.cron.length, '', inv.cron.length ? `<pre class="log">${inv.cron.map((c) => esc(c.user + ': ' + c.line)).join('\n')}</pre>` : none)}
    ${inv.ufw ? sec('Tường lửa ufw', inv.ufw.rules.length + ' luật', tag(inv.ufw.active ? 'ok' : 'warn', inv.ufw.active ? 'đang bật' : 'đang tắt'), inv.ufw.rules.length ? inv.ufw.rules.map((r) =>
      `<span class="tag${/^2022\b/.test(r.to) ? ' warn' : ''}">${esc(r.to)} ${esc(r.action)} ${esc(r.from)}</span>`).join('') : none, !inv.ufw.active) : ''}
    ${sec('User đăng nhập được', inv.users.filter((u) => u.login).length, '', inv.users.filter((u) => u.login).map((u) => `<span class="tag">${esc(u.user)} <span class="muted">${esc(u.home)}</span></span>`).join(''))}
    ${inv.ssh_keys ? sec('Key SSH được phép đăng nhập', inv.ssh_keys.length, '', tbl(['User', 'Loại', 'Chú thích', 'Dấu vân tay', 'Tùy chọn'],
      inv.ssh_keys.map((k) => `<tr><td>${esc(k.user)}</td><td class="mono small">${esc(k.type)}</td><td>${esc(k.comment)}</td><td class="mono small">${esc(k.fingerprint || '')}</td><td class="mono small">${esc(k.options)}</td></tr>`).join(''))) : ''}
    ${inv.apt_sources ? sec('Kho apt bên thứ ba', inv.apt_sources.length, '', inv.apt_sources.map((x) => `<div class="small"><span class="mono">${esc(x.file)}</span>: ${x.urls.map(esc).join(', ')}</div>`).join('') || none) : ''}`;
}

/* ---------- trang Job ---------- */
export const JOB_STATE = { running: tag('acc', 'đang chạy'), done: tag('ok', 'xong'), failed: tag('bad', 'lỗi'), lost: tag('bad', 'bị dừng giữa chừng') };
async function loadJobs() {
  const r = await get('jobs', '&id=' + encodeURIComponent(ctx.cur())).catch((e) => ({ ok: false, error: e.message }));
  const box = $('#c-jobs');
  if (!r.ok) { box.innerHTML = `<h2>Job</h2><div class="err">${esc(r.error)}</div>`; return; }
  adoptRunning(r.jobs);
  const st = JOB_STATE;
  box.innerHTML = `<div class="chart-head"><h2>Job gần đây</h2><button type="button" class="sm" id="jobs-reload">Tải lại</button></div>
    ${r.jobs.length ? `<div class="scroll"><table><tr><th>Lúc</th><th>Việc</th><th>Kết quả</th><th></th></tr>
      ${r.jobs.map((j) => `<tr><td class="small nowrap">${esc(ago(j.start))}<div class="muted">${new Date(j.start * 1000).toLocaleString('vi-VN')}</div></td><td>${esc(j.title)}</td>
        <td>${st[j.state] || esc(j.state)}${j.code ? ` <span class="muted small">mã ${j.code}</span>` : ''}</td>
        <td><button type="button" class="sm" data-openjob="${esc(j.id)}" data-title="${esc(j.title)}">Xem log</button></td></tr>`).join('')}</table></div>`
      : '<div class="muted">Chưa có job nào.</div>'}`;
}

/* ---------- sự kiện ---------- */
export function initManage(c) {
  ctx = c;
  // job dọn đồ xong (phát khi đúng server đang chọn): tải lại danh sách, kể cả khi job lỗi
  document.addEventListener('vps:job-done', (e) => { if (leftoverJobs.delete(e.detail?.job)) loadLeftovers(); });
  $('#tab-server').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.svc) svcAction(b.dataset.svc, b.dataset.unit);
    else if (b.dataset.logUnit) showLogs('unit', b.dataset.logUnit, 'Log ' + b.dataset.logUnit.replace(/\.service$/, ''));
    else if (b.dataset.logFile) showLogs('file', b.dataset.logFile, 'Log ' + b.dataset.logFile);
    else if (b.dataset.openjob) followJob(b.dataset.openjob, b.dataset.title);
    else if (b.id === 'inv-reload') loadInventory();
    else if (b.id === 'left-reload') loadLeftovers();
    else if (b.dataset.leftTrash) leftTrash(b.dataset.leftType, b.dataset.leftId);
    else if (b.dataset.leftDelete) leftDelete(b.dataset.leftType, b.dataset.leftId);
    else if (b.dataset.trashRestore) trashRestore(b.dataset.tid);
    else if (b.dataset.trashPurge) trashPurge(b.dataset.tid);
    else if (b.id === 'jobs-reload') loadJobs();
    else if (b.dataset.job && !b.dataset.srv) {   // nút có data-srv thuộc trang toàn bộ (Xem log), do overview.js / fleetpages.js xử lý
      const k = b.dataset.job;
      if (k === 'php-install') startJob(k, [$('#i-php-ver').value], `Cài PHP ${$('#i-php-ver').value}-FPM trên VPS?\n(Không ảnh hưởng site đang chạy.)`);
      else if (k === 'php-ext') phpExtDialog(b.dataset.ver);
      else if (k === 'php-tune') startJob(k, [b.dataset.ver], `PHP ${b.dataset.ver}: chuyển pool www sang ondemand + opcache 64MB?\nÁp dụng bằng reload (không gián đoạn).`);
      else if (k === 'pg-install') startJob(k, [$('#i-pg-ver').value], `Cài PostgreSQL ${$('#i-pg-ver').value}? (~40-80MB RAM khi chạy)`);
      else if (k === 'node-install') startJob(k, [$('#i-node-ver').value]);
      else if (k === 'mysql-tune') startJob(k, [], 'Ghi cấu hình MySQL cho máy 2GB?\nChỉ ghi file + kiểm tra hợp lệ; KHÔNG restart MySQL.');
      else if (k === 'redis-install') startJob(k, [], 'Cài Redis (giới hạn 64MB, chỉ nghe localhost)?');
      else if (k === 'fail2ban-install') startJob(k, [], 'Cài/bật fail2ban cho SSH?\nIP nhập sai mật khẩu 5 lần trong 10 phút bị chặn 1 giờ (đăng nhập bằng key không bị ảnh hưởng).');
      else startJob(k, []);
    }
  });
}
export function onStatus() { if (sub === 'install') renderInstall(); }
