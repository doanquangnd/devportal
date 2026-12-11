/* VPS Portal: tab con của một server — dịch vụ (thao tác, log), cài đặt, kiểm kê, job. */
import { $, $$, esc, fmtBytes, get, post, toast, toastResult } from './core.js';

let ctx = null;          // { cur(), status(), reload() } do app.js cung cấp
let sub = 'overview';
let jobTimer = null;
let inv = null;

const tag = (cls, text, title = '') => `<span class="tag ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
const PHP_VERSIONS = ['7.4', '8.0', '8.1', '8.2', '8.3', '8.4'];
const PHP_EXT = ['mbstring', 'xml', 'curl', 'zip', 'mysql', 'pgsql', 'sqlite3', 'gd', 'intl', 'bcmath', 'opcache', 'redis',
  'imagick', 'soap', 'ldap', 'memcached', 'mongodb', 'xdebug', 'gmp', 'readline', 'igbinary'];
const PG_VERSIONS = ['14', '15', '16', '17'];
const NODE_MAJORS = ['18', '20', '22', '24'];
// dịch vụ mà restart/stop làm site đang chạy gián đoạn
const DISRUPT = /^(nginx|php.*-fpm|mysql|mariadb|postgresql@.*|redis-server|supervisor)\.service$/;

/* ---------- tab con ---------- */
export function showSub(name) {
  sub = name;
  $$('#subtabs .seg').forEach((b) => b.classList.toggle('on', b.dataset.sub === name));
  $$('#tab-server [data-pane]').forEach((p) => (p.hidden = p.dataset.pane !== name));
  if (name === 'install') renderInstall();
  if (name === 'inventory' && !inv) loadInventory();
  if (name === 'jobs') loadJobs();
}
export const currentSub = () => sub;
export function resetServer() { inv = null; showSub('overview'); }

/* ---------- console job ---------- */
export function openCon(title, extra = '') {
  clearInterval(jobTimer);
  $('#con-title').textContent = title;
  $('#con-extra').innerHTML = extra;
  $('#con-out').textContent = '';
  $('#con-status').textContent = '';
  const d = $('#con');
  if (!d.open) d.showModal();
}
$('#con-close').addEventListener('click', () => { clearInterval(jobTimer); $('#con').close(); });
$('#con').addEventListener('close', () => clearInterval(jobTimer));

export function followJob(job, title) {
  const id = ctx.cur();
  openCon(title, '<div class="muted small">Job chạy trên VPS (systemd). Đóng cửa sổ này không làm dừng job; xem lại ở tab Job.</div>');
  $('#con-status').innerHTML = '<span class="tag acc">đang chạy…</span>';
  let off = 0, busy = false, fails = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const j = await get('job', `&id=${encodeURIComponent(id)}&job=${encodeURIComponent(job)}&off=${off}`);
      if (!j.ok) throw new Error(j.error || 'lỗi');
      fails = 0;
      const pre = $('#con-out');
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
      if (j.text) { pre.textContent += j.text; off = j.offset; }
      if (atBottom) pre.scrollTop = pre.scrollHeight;
      if (j.state !== 'running' && !j.text) {
        clearInterval(jobTimer);
        $('#con-status').innerHTML = j.state === 'done' ? tag('ok', 'hoàn tất')
          : j.state === 'lost' ? tag('bad', 'job bị dừng giữa chừng (không có mã thoát)') : tag('bad', `lỗi (mã ${j.code})`);
        ctx.reload();
        if (sub === 'jobs') loadJobs();
      }
    } catch (e) {
      if (++fails >= 3) $('#con-status').innerHTML = tag('warn', 'mất kết nối, đang thử lại… (job vẫn chạy trên VPS)');
    } finally { busy = false; }
  };
  tick();
  jobTimer = setInterval(tick, 1500);
}

async function startJob(kind, params = [], confirmMsg = '') {
  if (confirmMsg && !confirm(confirmMsg)) return;
  const r = await post('job', { id: ctx.cur(), kind, params });
  if (!r.ok) { toastResult(r); return; }
  followJob(r.job, r.title);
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
  const u = s.unit;
  const b = (act, label, cls = '') => `<button type="button" class="sm ${cls}" data-svc="${act}" data-unit="${esc(u)}">${label}</button>`;
  const btns = [];
  if (s.active === 'active') {
    if (u !== 'mysql.service' && u !== 'redis-server.service' && u !== 'ufw.service') btns.push(b('reload', 'Reload'));
    if (u !== 'ssh.service') btns.push(b('restart', 'Restart'), b('stop', 'Dừng', 'danger'));
  } else btns.push(b('start', 'Chạy', 'primary'));
  if (s.enabled === 'disabled') btns.push(b('enable', 'Tự chạy'));
  btns.push(`<button type="button" class="sm" data-log-unit="${esc(u)}">Log</button>`);
  return `<div class="actions nowrap">${btns.join('')}</div>`;
}

async function svcAction(action, unit) {
  const name = unit.replace(/\.service$/, '');
  if ((action === 'restart' || action === 'stop') && DISRUPT.test(unit)) {
    const msg = action === 'stop'
      ? `Dừng ${name}?\nCác site đang dùng ${name} sẽ NGỪNG hoạt động cho tới khi chạy lại.`
      : `Restart ${name}?\nSite đang dùng ${name} sẽ gián đoạn vài giây.${unit.startsWith('nginx') || unit.includes('fpm') ? '\n(Thường chỉ cần Reload: không gián đoạn.)' : ''}`;
    if (!confirm(msg)) return;
  }
  const r = await post('svc', { id: ctx.cur(), action, unit });
  toastResult(r);
  ctx.reload();
}

/* ---------- tab Cài đặt ---------- */
function renderInstall() {
  const d = ctx.status();
  if (!d) { $('#c-i-php').innerHTML = '<div class="muted">Chưa có trạng thái server.</div>'; return; }
  const v = d.versions;
  const php = v.php_fpm || [];
  $('#c-i-php').innerHTML = `<h2>PHP-FPM</h2>
    ${php.length ? `<table>${php.map((x) => `<tr><td><b>PHP ${esc(x)}</b></td><td><div class="actions">
        <button type="button" class="sm" data-job="php-ext" data-ver="${esc(x)}">Extension…</button>
        <button type="button" class="sm" data-job="php-tune" data-ver="${esc(x)}" title="pool www: pm=ondemand, opcache 64MB, memory_limit 256M; reload không gián đoạn">Tối ưu RAM</button>
        <button type="button" class="sm" data-log-unit="php${esc(x)}-fpm.service">Log</button></div></td></tr>`).join('')}</table>`
      : '<div class="muted">Chưa cài PHP-FPM.</div>'}
    <div class="actions" style="margin-top:10px">
      <select id="i-php-ver">${PHP_VERSIONS.filter((x) => !php.includes(x)).map((x) => `<option${x === '8.3' ? ' selected' : ''}>${x}</option>`).join('')}</select>
      <button type="button" class="sm primary" data-job="php-install">Cài phiên bản này</button></div>
    <div class="muted small">PPA ondrej/php, chỉ FPM + CLI (không kéo Apache), extension thường dùng cho Laravel. Pool www chạy kiểu ondemand: không tốn RAM khi rảnh. Cài thêm phiên bản không ảnh hưởng site đang chạy.</div>`;

  const pg = v.postgresql || [];
  $('#c-i-db').innerHTML = `<h2>Database &amp; cache</h2>
    <div class="kv">
      <div>${v.mariadb ? 'MariaDB' : 'MySQL'}</div><div>${v.mysql ? `<span class="mono">${esc(v.mysql)}</span>
        <button type="button" class="sm" data-job="mysql-tune" title="performance_schema OFF, buffer pool 128M, max_connections 40">Cấu hình cho 2GB</button>` : '<span class="muted">chưa cài</span>'}</div>
      <div>PostgreSQL</div><div>${pg.map((x) => tag('acc', x)).join('') || '<span class="muted">chưa cài</span>'}
        <select id="i-pg-ver">${PG_VERSIONS.filter((x) => !pg.includes(x)).map((x) => `<option${x === '16' ? ' selected' : ''}>${x}</option>`).join('')}</select>
        <button type="button" class="sm" data-job="pg-install">Cài</button></div>
      <div>Redis</div><div>${v.redis ? `<span class="mono">${esc(v.redis)}</span>` : '<button type="button" class="sm" data-job="redis-install">Cài Redis</button>'}</div>
    </div>
    <div class="muted small">MySQL: chỉ ghi file cấu hình, <b>không tự restart</b> (site đang chạy). Restart ở tab Tổng quan → Dịch vụ khi tiện.
      PostgreSQL/Redis cài mới: giới hạn RAM sẵn (shared_buffers 64MB, maxmemory 64MB), chỉ nghe localhost.</div>`;

  const node = v.node || [];
  $('#c-i-runtime').innerHTML = `<h2>Node &amp; Python</h2>
    <div class="kv">
      <div>Node (hệ thống)</div><div>${v.node_system ? `<span class="mono">${esc(v.node_system)}</span>` : '<span class="muted">không có</span>'}</div>
      <div>Node trong /opt/node</div><div>${node.map((x) => tag('acc', x)).join('') || '<span class="muted">chưa có</span>'}
        <select id="i-node-ver">${NODE_MAJORS.map((x) => `<option${x === '22' ? ' selected' : ''}>${x}</option>`).join('')}</select>
        <button type="button" class="sm" data-job="node-install">Cài</button></div>
      <div>Python</div><div><span class="mono">${esc(v.python3)}</span></div>
      <div>uv</div><div>${v.uv ? `<span class="mono">${esc(v.uv)}</span> ` : ''}<button type="button" class="sm" data-job="uv-install">${v.uv ? 'Cập nhật' : 'Cài uv'}</button></div>
    </div>
    <div class="muted small">Node tải bản chính thức từ nodejs.org (kiểm tra SHA256) vào /opt/node/&lt;phiên bản&gt;, mỗi app chọn bản riêng; không đụng Node hệ thống.
      uv quản lý phiên bản Python + virtualenv cho app Python.</div>`;

  const x = d.security;
  const f2b = d.services.find((s) => s.unit === 'fail2ban.service');
  $('#c-i-system').innerHTML = `<h2>Hệ thống</h2>
    <div class="kv">
      <div>fail2ban</div><div>${f2b?.active === 'active' ? tag('ok', 'đang chạy') : `<button type="button" class="sm" data-job="fail2ban-install">${f2b ? 'Cấu hình + bật' : 'Cài'}</button>`}
        <span class="muted small">chặn IP dò mật khẩu SSH (cổng ${esc(x.ssh_port)})</span></div>
      <div>Swap</div><div>${fmtBytes(d.mem.swap_total)} · <button type="button" class="sm" data-job="swappiness">swappiness 10</button></div>
      <div>Gói apt</div><div><button type="button" class="sm" data-job="apt-update">Kiểm tra cập nhật</button>
        ${x.reboot_required ? tag('warn', 'cần reboot') : ''}</div>
    </div>`;
}

function phpExtDialog(ver) {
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
    if (ext.length) startJob('php-ext', [ver, ...ext]);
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

function renderAudit(a) {
  const box = $('#c-audit');
  if (!box) return;
  if (!a.ok) { box.innerHTML = `<h2>Kiểm tra bất thường</h2><div class="err">${esc(a.error)}</div>`; return; }
  const when = (t) => new Date(t * 1000).toLocaleString('vi-VN');
  box.innerHTML = `<h2>Kiểm tra bất thường (chỉ đọc)</h2>
    ${a.suspicious.length ? `<div class="scroll"><table><tr><th>Mức</th><th>Tiến trình</th><th>Lý do</th><th>Bắt đầu</th><th>Cổng</th></tr>
      ${a.suspicious.map((x) => `<tr><td>${x.level === 'high' ? tag('bad', 'cao') : tag('', 'thấp', 'Thường do gói vừa nâng cấp: tiến trình cũ vẫn chạy file đã bị thay')}</td>
        <td class="mono small"><b>${esc(x.user)}</b> pid ${x.pid}<div>${esc(x.exe)}</div><div class="muted">${esc(x.argv)}</div><div class="muted">cha: ${esc(x.parent || '?')}</div></td>
        <td class="small">${x.reasons.map(esc).join('<br>')}</td><td class="small">${when(x.started)}</td>
        <td class="mono small">${x.ports.map((p) => esc(p.port + ' ' + p.addr)).join('<br>') || '–'}</td></tr>`).join('')}</table></div>`
      : `<div>${tag('ok', 'không thấy tiến trình lạ')}</div>`}
    <h3 class="invh">User</h3><div class="scroll"><table><tr><th>User</th><th>Đăng nhập</th><th>sudo</th><th>Mật khẩu</th><th class="num">Key</th><th>Lần cuối</th><th>Đang chạy</th></tr>
      ${a.users.map((u) => `<tr><td><b>${esc(u.user)}</b> <span class="muted small">uid ${u.uid}</span><div class="mono small muted">${esc(u.home)}</div></td>
        <td>${u.login ? esc(u.shell) : '<span class="muted">không</span>'}</td><td>${u.sudo ? tag('warn', 'có') : '–'}</td>
        <td>${tag(u.password === 'KHÔNG mật khẩu' ? 'bad' : '', u.password)}</td><td class="num">${u.keys}</td>
        <td class="small">${esc(u.lastlog || '')}</td><td class="mono small">${(u.proc_names || []).map(esc).join('<br>')}</td></tr>`).join('')}</table></div>
    <h3 class="invh">sudoers</h3><pre class="log">${a.sudoers.map((x) => esc(x.file + ': ' + x.line)).join('\n')}</pre>
    <h3 class="invh">Đăng nhập SSH thành công (14 ngày) · ${tag(a.failed_logins_24h > 20 ? 'warn' : '', a.failed_logins_24h + ' lần sai trong 24 giờ')}</h3>
    <pre class="log">${a.logins.map(esc).join('\n') || '(không có)'}</pre>`;
}

function renderInventory(err) {
  const box = $('#c-inv');
  if (!inv) { box.innerHTML = `<h2>Kiểm kê</h2><div class="err">${esc(err || 'không có dữ liệu')}</div>`; return; }
  const n = inv.nginx, p = inv.panel;
  const sec = (title, html) => `<h3 class="invh">${title}</h3>${html}`;
  const panelHits = p.units.length + p.procs.length + p.paths.length + p.users.length;
  box.innerHTML = `<div class="chart-head"><h2>Kiểm kê server</h2><div class="actions">
      ${err ? `<span class="err small">${esc(err)} (đang hiện bản lưu)</span>` : ''}<button type="button" class="sm" id="inv-reload">Kiểm kê lại</button></div></div>
    <div class="muted small">Chỉ đọc. Dùng để lên danh sách chuyển site sang VPS Portal trước khi gỡ FlashPanel.</div>
    ${sec(`Panel khác trên máy ${panelHits ? tag('warn', 'FlashPanel / panel khác') : tag('ok', 'không thấy')}`, panelHits ? `<div class="kv">
      <div>Unit systemd</div><div class="mono small">${p.units.map(esc).join(', ') || '–'}</div>
      <div>Tiến trình</div><div class="small">${p.procs.map((x) => `<div class="mono">${esc(x.user)} · ${fmtBytes(x.rss)} · ${esc(x.cmd)}</div>`).join('') || '–'}</div>
      <div>Thư mục</div><div class="mono small">${p.paths.map(esc).join(', ') || '–'}</div>
      <div>User</div><div class="mono small">${p.users.map(esc).join(', ') || '–'}</div>
      <div>Cổng</div><div class="mono small">${p.ports.map((x) => esc(x.port + '/' + x.proto + ' ' + x.addr)).join(', ') || '–'}</div></div>` : '')}
    ${sec(`Site nginx (${n.ok ? n.sites.length : '?'})`, n.ok ? `<div class="scroll"><table>
      <tr><th>Domain</th><th>Kiểu</th><th>Thư mục / đích</th><th>SSL</th><th>File</th></tr>
      ${n.sites.map((s) => `<tr><td>${s.server_name.map((d) => `<div>${esc(d)}</div>`).join('') || '<span class="muted">(mặc định)</span>'}</td>
        <td>${s.proxy_pass.length ? tag('acc', 'proxy') : s.fastcgi_pass.length ? tag('acc', 'PHP') : s.root ? tag('', 'tĩnh') : '–'}</td>
        <td class="mono small">${esc(s.root || '')}${s.proxy_pass.map((x) => `<div>→ ${esc(x)}</div>`).join('')}${s.fastcgi_pass.map((x) => `<div>fcgi ${esc(x)}</div>`).join('')}</td>
        <td>${s.ssl ? tag('ok', 'có') : '–'}</td><td class="mono small">${esc(s.file)}</td></tr>`).join('')}</table></div>`
      : `<div class="err">${esc(n.error)}</div>`)}
    ${sec(`Supervisor (${inv.supervisor.length})`, inv.supervisor.length ? `<div class="scroll"><table><tr><th>Chương trình</th><th>Trạng thái</th><th>Lệnh</th><th>User</th></tr>
      ${inv.supervisor.map((x) => `<tr><td><b>${esc(x.name)}</b><div class="mono small muted">${esc(x.file)}</div></td><td>${tag(x.state === 'RUNNING' ? 'ok' : 'warn', x.state || '?')}</td>
        <td class="mono small">${esc(x.command || '')}<div class="muted">${esc(x.directory || '')}</div></td><td>${esc(x.user || '')}</td></tr>`).join('')}</table></div>` : '<div class="muted">không có</div>')}
    ${sec(`Unit systemd tự tạo (${inv.units.length})`, inv.units.length ? `<div class="scroll"><table><tr><th>Unit</th><th>Trạng thái</th><th>Lệnh</th></tr>
      ${inv.units.map((x) => `<tr><td class="mono">${esc(x.unit)}</td><td>${tag(x.active === 'active' ? 'ok' : '', x.active || '?')} <span class="muted small">${esc(x.enabled || '')}</span></td>
        <td class="mono small">${esc(x.exec || '')}${x.user ? ` <span class="muted">(${esc(x.user)})</span>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="muted">không có</div>')}
    ${sec('MySQL', inv.mysql.ok ? `<div class="scroll"><table><tr><th>Database</th><th class="num">Bảng</th><th class="num">Dung lượng</th></tr>
      ${inv.mysql.databases.map((x) => `<tr><td class="mono">${esc(x.name)}</td><td class="num">${x.tables}</td><td class="num">${fmtBytes(x.size)}</td></tr>`).join('')}</table></div>
      <div class="small muted">User: ${inv.mysql.users.map((u) => `<span class="mono">${esc(u.user)}@${esc(u.host)}</span>`).join(', ')}</div>` : `<div class="err">${esc(inv.mysql.error)}</div>`)}
    ${sec(`Cron (${inv.cron.length})`, inv.cron.length ? `<pre class="log">${inv.cron.map((c) => esc(c.user + ': ' + c.line)).join('\n')}</pre>` : '<div class="muted">không có</div>')}
    ${sec(`Chứng chỉ Let's Encrypt (${inv.certs.length})`, inv.certs.length ? inv.certs.map((c) => {
      const days = c.expires ? Math.round((c.expires * 1000 - Date.now()) / 864e5) : null;
      return `<div>${tag(days == null ? '' : days < 15 ? 'bad' : days < 30 ? 'warn' : 'ok', days == null ? '?' : `còn ${days} ngày`)} <b>${esc(c.name)}</b> <span class="mono small muted">${c.domains.map(esc).join(', ')}</span></div>`;
    }).join('') : '<div class="muted">không có</div>')}
    ${sec('User đăng nhập được', inv.users.filter((u) => u.login).map((u) => `<span class="tag">${esc(u.user)} <span class="muted">${esc(u.home)}</span></span>`).join(''))}
    ${inv.ssh_keys ? sec(`Key SSH được phép đăng nhập (${inv.ssh_keys.length})`, `<div class="scroll"><table><tr><th>User</th><th>Loại</th><th>Chú thích</th><th>Dấu vân tay</th><th>Tùy chọn</th></tr>
      ${inv.ssh_keys.map((k) => `<tr><td>${esc(k.user)}</td><td class="mono small">${esc(k.type)}</td><td>${esc(k.comment)}</td><td class="mono small">${esc(k.fingerprint || '')}</td><td class="mono small">${esc(k.options)}</td></tr>`).join('')}</table></div>`) : ''}
    ${inv.ufw ? sec(`Tường lửa ufw ${inv.ufw.active ? tag('ok', 'bật') : tag('warn', 'tắt')}`, inv.ufw.rules.length ? inv.ufw.rules.map((r) =>
      `<span class="tag${/^2022\b/.test(r.to) ? ' warn' : ''}">${esc(r.to)} ${esc(r.action)} ${esc(r.from)}</span>`).join('') : '<div class="muted">không có luật</div>') : ''}
    ${inv.certbot ? sec('Gia hạn chứng chỉ', `<div class="small">certbot.timer: ${tag(inv.certbot.timer === 'active' ? 'ok' : 'warn', inv.certbot.timer || '?')}
      ${inv.certbot.renewal.map((c) => `<div><b>${esc(c.name)}</b>: authenticator <span class="mono">${esc(c.authenticator)}</span>, installer <span class="mono">${esc(c.installer || '–')}</span></div>`).join('')}</div>`) : ''}
    ${inv.apt_sources ? sec('Kho apt bên thứ ba', inv.apt_sources.map((x) => `<div class="small"><span class="mono">${esc(x.file)}</span>: ${x.urls.map(esc).join(', ')}</div>`).join('') || '<div class="muted">không có</div>') : ''}`;
}

/* ---------- tab Job ---------- */
async function loadJobs() {
  const r = await get('jobs', '&id=' + encodeURIComponent(ctx.cur())).catch((e) => ({ ok: false, error: e.message }));
  const box = $('#c-jobs');
  if (!r.ok) { box.innerHTML = `<h2>Job</h2><div class="err">${esc(r.error)}</div>`; return; }
  const st = { running: tag('acc', 'đang chạy'), done: tag('ok', 'xong'), failed: tag('bad', 'lỗi'), lost: tag('bad', 'bị dừng') };
  box.innerHTML = `<div class="chart-head"><h2>Job gần đây</h2><button type="button" class="sm" id="jobs-reload">Tải lại</button></div>
    ${r.jobs.length ? `<div class="scroll"><table><tr><th>Lúc</th><th>Việc</th><th>Kết quả</th><th></th></tr>
      ${r.jobs.map((j) => `<tr><td class="small">${new Date(j.start * 1000).toLocaleString('vi-VN')}</td><td>${esc(j.title)}</td>
        <td>${st[j.state] || esc(j.state)}${j.code ? ` <span class="muted small">mã ${j.code}</span>` : ''}</td>
        <td><button type="button" class="sm" data-openjob="${esc(j.id)}" data-title="${esc(j.title)}">Xem log</button></td></tr>`).join('')}</table></div>`
      : '<div class="muted">Chưa có job nào.</div>'}`;
}

/* ---------- sự kiện ---------- */
export function initManage(c) {
  ctx = c;
  $('#subtabs').addEventListener('click', (e) => { const b = e.target.closest('[data-sub]'); if (b) showSub(b.dataset.sub); });
  $('#tab-server').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.svc) svcAction(b.dataset.svc, b.dataset.unit);
    else if (b.dataset.logUnit) showLogs('unit', b.dataset.logUnit, 'Log ' + b.dataset.logUnit.replace(/\.service$/, ''));
    else if (b.dataset.logFile) showLogs('file', b.dataset.logFile, 'Log ' + b.dataset.logFile);
    else if (b.dataset.openjob) followJob(b.dataset.openjob, b.dataset.title);
    else if (b.id === 'inv-reload') loadInventory();
    else if (b.id === 'jobs-reload') loadJobs();
    else if (b.dataset.job) {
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
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#con').open) clearInterval(jobTimer); });
}
export function onStatus() { if (sub === 'install') renderInstall(); }
