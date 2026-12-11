/* VPS Portal: danh sách server, trạng thái một server (qua vpsctl status), thêm server. */
import { $, $$, esc, fmtBytes, fmtDur, get, level, pct, post, toast, toastResult } from './core.js';
import { initManage, onStatus, resetServer, serviceActions } from './manage.js';
import { initApps } from './apps.js';
import { initMonitor, resetMonitor } from './monitor.js';
import { initBackup, syncBackups } from './backup.js';

let servers = [], pubkey = null, installer = null;
let cur = null;          // id server đang xem
let st = null;           // trạng thái gần nhất { ok, ..., live, cached }
let netPrev = null;      // để tính tốc độ mạng giữa hai lần làm mới
let timer = null;

const ago = (t) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - t));
  return s < 60 ? `${s} giây trước` : s < 3600 ? `${Math.round(s / 60)} phút trước` : s < 86400 ? `${Math.round(s / 3600)} giờ trước` : new Date(t * 1000).toLocaleString('vi-VN');
};
const tag = (cls, text, title = '') => `<span class="tag ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;

/* ---------- điều hướng ---------- */
function setSidebar(open) {
  document.body.classList.toggle('nav-open', open);
  $('#scrim').hidden = !open;
}
$('#menubtn').addEventListener('click', () => setSidebar(!document.body.classList.contains('nav-open')));
$('#scrim').addEventListener('click', () => setSidebar(false));

function show(view, id) {
  cur = view === 'server' ? id : null;
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + view));
  $$('#nav a').forEach((a) => a.classList.toggle('on', view === 'server' ? a.dataset.srv === id : a.dataset.tab === view));
  const s = servers.find((x) => x.id === id);
  $('#page-title').textContent = view === 'server' ? (s?.name || id) : 'Thêm server';
  document.title = $('#page-title').textContent + ' · VPS Portal';
  history.replaceState(null, '', view === 'server' ? '#srv=' + id : '#add');
  setSidebar(false);
  if (view === 'server') { st = null; netPrev = null; resetServer(); resetMonitor(); renderServer(); loadStatus(); } else renderSetup();
}
$('#nav').addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  if (a.dataset.srv) show('server', a.dataset.srv);
  else if (a.dataset.tab === 'add') show('add');
});

function renderNav() {
  $('#srv-nav').innerHTML = servers.map((s) => `<a data-srv="${esc(s.id)}" title="${esc(s.host)}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>
      <span>${esc(s.name)}</span></a>`).join('') || '<div class="muted small" style="padding:4px 14px">chưa có server</div>';
}

async function loadServers() {
  const d = await get('servers');
  servers = d.servers; pubkey = d.pubkey; installer = d.installer;
  renderNav();
}

/* ---------- trạng thái ---------- */
async function loadStatus() {
  if (!cur) return;
  const id = cur;
  $('#stamp').textContent = 'đang kết nối…';
  let r;
  try { r = await get('status', '&id=' + encodeURIComponent(id)); } catch (e) { r = { ok: false, error: e.message }; }
  if (id !== cur) return;
  if (r.ok && st?.ok && st.net && r.time > st.time) netPrev = { ...st.net, time: st.time };
  st = r;
  renderServer();
  onStatus();
  if (r.ok) syncBackups(true);   // kéo bản backup mới về máy (một lần mỗi server mỗi lần mở trang)
  $('#stamp').textContent = r.ok ? `cập nhật ${new Date().toLocaleTimeString('vi-VN')} · ${r._ms} ms` : 'mất kết nối';
}

function renderServer() {
  const s = servers.find((x) => x.id === cur);
  if (!s) return;
  const d = st?.ok ? st : st?.cached || null;
  const ban = $('#srv-banner');
  if (st && !st.ok) {
    ban.hidden = false;
    ban.innerHTML = `<b>Không lấy được trạng thái.</b> <span style="white-space:pre-wrap">${esc(st.error)}</span>
      ${st.cached ? `<div class="muted small">Đang hiện số liệu lưu lúc ${esc(ago(st.cached.time))}.</div>` : ''}`;
  } else ban.hidden = true;

  $('#c-head').innerHTML = `<div class="chart-head"><h2>${esc(s.name)}</h2>
      <div class="actions"><button type="button" class="sm" data-act="test">Kiểm tra kết nối</button>
        <button type="button" class="sm" data-act="edit">Sửa</button>
        <button type="button" class="sm danger" data-act="delete">Xóa khỏi dashboard</button></div></div>
    <div class="kv">
      <div>SSH</div><div class="mono">${esc(s.user)}@${esc(s.host)}:${esc(s.port)}</div>
      <div>Host key</div><div class="mono small">${s.fingerprint ? esc(s.fingerprint) : '<span class="muted">chưa kết nối lần nào</span>'}
        ${s.fingerprint ? '<button type="button" class="sm linkbtn" data-act="forget" title="Dùng khi cài lại VPS (host key đổi)">Quên host key</button>' : ''}</div>
      ${d ? `<div>Hệ điều hành</div><div>${esc(d.os.name)} · ${esc(d.os.arch)} · kernel <span class="mono">${esc(d.os.kernel)}</span>${d.os.virt ? ' · ' + esc(d.os.virt) : ''}</div>
      <div>Hostname</div><div class="mono">${esc(d.os.hostname)}</div>
      <div>Chạy liên tục</div><div>${fmtDur(d.uptime)}</div>
      <div>vpsctl</div><div class="mono">${esc(d.version)}</div>` : ''}
    </div>`;
  if (!d) {
    $('#kpis').innerHTML = `<div class="muted">${st ? 'Chưa có số liệu.' : 'đang tải…'}</div>`;
    ['#c-services', '#c-security', '#c-versions', '#c-ports'].forEach((q) => { $(q).innerHTML = $(q).querySelector('h2').outerHTML + '<div class="muted">–</div>'; });
    return;
  }
  renderKpis(d);
  renderServices(d);
  renderSecurity(d);
  renderVersions(d);
  renderPorts(d);
}

function kpi(label, value, sub, cls = '') {
  return `<div class="kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value ${cls}">${value}</div><div class="kpi-sub">${sub}</div></div>`;
}
function renderKpis(d) {
  const m = d.mem, memP = pct(m.used, m.total), swapP = pct(m.swap_used, m.swap_total);
  const root = d.disks.find((x) => x.mount === '/') || d.disks[0];
  const diskP = root ? pct(root.used, root.total) : 0;
  let net = '–', netSub = 'tổng: ↓ ' + fmtBytes(d.net.rx) + ' · ↑ ' + fmtBytes(d.net.tx);
  if (netPrev && d.time > netPrev.time) {
    const dt = d.time - netPrev.time;
    net = `↓ ${fmtBytes((d.net.rx - netPrev.rx) / dt)}/s`;
    netSub = `↑ ${fmtBytes((d.net.tx - netPrev.tx) / dt)}/s`;
  }
  $('#kpis').innerHTML = [
    kpi('CPU', d.cpu.pct + '%', `${d.cpus} nhân · load ${d.load.join(' / ')}${d.cpu.steal >= 5 ? ' ' + tag('warn', 'steal ' + d.cpu.steal + '%', 'Host của nhà cung cấp đang giành CPU') : ''}`, level(d.cpu.pct)),
    kpi('RAM', memP + '%', `${fmtBytes(m.used)} / ${fmtBytes(m.total)} · còn ${fmtBytes(m.available)}`, level(memP)),
    kpi('Swap', m.swap_total ? swapP + '%' : '–', m.swap_total ? `${fmtBytes(m.swap_used)} / ${fmtBytes(m.swap_total)}` : tag('warn', 'chưa có swap', 'VPS 2GB nên có swap 2GB'), m.swap_total ? level(swapP) : ''),
    kpi('Ổ đĩa /', root ? diskP + '%' : '–', root ? `${fmtBytes(root.used)} / ${fmtBytes(root.total)} · trống ${fmtBytes(root.free)}` : '', level(diskP)),
    kpi('Mạng', net, netSub),
  ].join('');
}

function renderServices(d) {
  const rows = d.services.map((s) => {
    const cls = s.active === 'active' ? 'ok' : s.active === 'failed' ? 'bad' : '';
    return `<tr><td><b>${esc(s.unit.replace(/\.service$/, ''))}</b><div class="muted small">${esc(s.desc)}</div></td>
      <td>${tag(cls, s.active === 'active' ? s.sub : s.active)}${s.restarts ? tag('warn', s.restarts + ' lần restart') : ''}</td>
      <td>${s.enabled === 'enabled' ? '<span class="muted">tự chạy</span>' : esc(s.enabled)}</td>
      <td class="num">${s.mem != null ? fmtBytes(s.mem) : '–'}</td>
      <td class="num">${s.uptime != null ? fmtDur(s.uptime) : '–'}</td>
      <td>${serviceActions(s)}</td></tr>`;
  }).join('');
  const total = d.services.reduce((a, s) => a + (s.mem || 0), 0);
  $('#c-services').innerHTML = `<h2>Dịch vụ</h2><div class="scroll"><table>
    <tr><th>Dịch vụ</th><th>Trạng thái</th><th>Khởi động</th><th class="num">RAM</th><th class="num">Đã chạy</th><th></th></tr>${rows}
    <tr><td colspan="3" class="muted">Tổng RAM các dịch vụ trên</td><td class="num"><b>${fmtBytes(total)}</b></td><td colspan="2"></td></tr></table></div>
    <div class="actions" style="margin-top:8px"><span class="muted small">Log file:</span>
      ${['nginx-error', 'nginx-access', 'mysql-error', 'syslog', 'auth', 'fail2ban'].map((f) => `<button type="button" class="sm" data-log-file="${f}">${f}</button>`).join('')}</div>
    <div class="muted small">Reload: nạp lại cấu hình, không gián đoạn. Restart/Dừng nginx, PHP, MySQL… sẽ làm site gián đoạn: luôn hỏi lại. nginx luôn được kiểm tra <span class="mono">nginx -t</span> trước.</div>`;
}

function renderSecurity(d) {
  const x = d.security, m = d.mem;
  const items = [
    [x.ssh_password ? 'bad' : 'ok', 'SSH đăng nhập bằng mật khẩu', x.ssh_password ? 'đang BẬT' : 'đã tắt', 'Nên tắt (PasswordAuthentication no) khi đã dùng key'],
    [x.ssh_root === 'yes' ? 'warn' : 'ok', 'SSH bằng root', x.ssh_root, 'prohibit-password: root chỉ vào được bằng key'],
    [x.ufw === 'active' ? 'ok' : 'warn', 'Tường lửa ufw', x.ufw ?? 'không rõ', 'Chỉ nên mở 22/80/443'],
    [m.swap_total ? 'ok' : 'warn', 'Swap', m.swap_total ? fmtBytes(m.swap_total) : 'chưa có', 'RAM 2GB: nên có swap 2GB, swappiness 10'],
    [x.reboot_required ? 'warn' : 'ok', 'Cần khởi động lại', x.reboot_required ? 'có (sau cập nhật kernel)' : 'không', ''],
  ];
  if (x.updates != null) items.push([x.security_updates ? 'warn' : 'ok', 'Gói chờ cập nhật', `${x.updates}${x.security_updates ? ` (${x.security_updates} bảo mật)` : ''}`, '']);
  $('#c-security').innerHTML = `<h2>Bảo mật &amp; cấu hình</h2><div class="kv">${items.map(([c, k, v, hint]) =>
    `<div>${esc(k)}</div><div>${tag(c, v, hint)}</div>`).join('')}</div>`;
}

function renderVersions(d) {
  const v = d.versions;
  const list = (a) => (a && a.length ? a.map((x) => tag('acc', x)).join('') : '<span class="muted">chưa cài</span>');
  const one = (x) => (x ? `<span class="mono">${esc(x)}</span>` : '<span class="muted">chưa cài</span>');
  $('#c-versions').innerHTML = `<h2>Phần mềm đã cài</h2><div class="kv">
    <div>nginx</div><div>${one(v.nginx)}</div>
    <div>PHP-FPM</div><div>${list(v.php_fpm)}</div>
    <div>${v.mariadb ? 'MariaDB' : 'MySQL'}</div><div>${one(v.mysql)}</div>
    <div>PostgreSQL</div><div>${list(v.postgresql)}</div>
    <div>Redis</div><div>${one(v.redis)}</div>
    <div>Node</div><div>${v.node.length ? list(v.node) : one(v.node_system)}</div>
    <div>Python</div><div>${one(v.python3)}${v.uv ? ' · uv ' + esc(v.uv) : ''}</div>
    <div>git</div><div>${one(v.git)}</div>
    <div>certbot</div><div>${one(v.certbot)}</div></div>`;
}

function renderPorts(d) {
  const rows = d.ports.map((p) => `<tr><td class="mono">${esc(p.port)}/${esc(p.proto)}</td>
    <td class="mono">${esc(p.addr)}</td>
    <td>${p.public ? tag('warn', 'mở ra ngoài', 'Nghe trên mọi địa chỉ hoặc IP public') : tag('ok', 'chỉ nội bộ')}</td>
    <td>${esc(p.proc || '–')}${p.pid ? ` <span class="muted small">pid ${esc(p.pid)}</span>` : ''}</td></tr>`).join('');
  $('#c-ports').innerHTML = `<h2>Cổng đang mở</h2><div class="scroll"><table>
    <tr><th>Cổng</th><th>Địa chỉ</th><th>Phạm vi</th><th>Tiến trình</th></tr>${rows}</table></div>
    <div class="muted small">"Mở ra ngoài" chưa chắc đã truy cập được từ internet: còn tùy tường lửa (ufw, firewall của nhà cung cấp).</div>`;
}

/* ---------- thao tác trên server ---------- */
$('#tab-server').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || !cur) return;
  const s = servers.find((x) => x.id === cur);
  const a = b.dataset.act;
  if (a === 'test') {
    const r = await post('server-test', { id: cur });
    toastResult(r);
    if (r.ok) { await loadServers(); renderNav(); show('server', cur); }
  } else if (a === 'delete') {
    if (!confirm(`Xóa ${s.name} khỏi dashboard?\nVPS không bị thay đổi (user panel, vpsctl vẫn còn).`)) return;
    const r = await post('server-delete', { id: cur });
    toastResult(r);
    if (r.ok) { await loadServers(); servers.length ? show('server', servers[0].id) : show('add'); }
  } else if (a === 'forget') {
    if (!confirm(`Quên host key của ${s.host}?\nChỉ làm khi bạn biết chắc VPS vừa được cài lại. Nếu không, host key đổi có thể là dấu hiệu bị giả mạo.`)) return;
    toastResult(await post('hostkey-forget', { id: cur }));
    await loadServers(); renderServer();
  } else if (a === 'edit') {
    show('add');
    const f = $('#srvForm');
    f.dataset.edit = s.id;
    f.name.value = s.name; f.host.value = s.host; f.port.value = s.port; f.user.value = s.user;
    f.querySelector('button[type=submit]').textContent = 'Lưu thay đổi';
  }
});

/* ---------- thêm server ---------- */
function renderSetup() {
  const target = 'root@IP-VPS';
  $('#c-setup').innerHTML = `<h2>Chuẩn bị VPS (một lần)</h2>
    <ol class="steps">
      <li>${pubkey ? `Key của dashboard: <code class="mono small">${esc(pubkey.slice(0, 40))}…</code>` : `Dashboard chưa có key SSH. <button type="button" class="sm primary" id="key-create">Tạo key</button> (hoặc để bước 2 tự tạo).`}</li>
      <li>Trong terminal WSL, chạy (thay <span class="mono">${target}</span> bằng tên Host trong <span class="mono">~/.ssh/config</span> hoặc <span class="mono">root@ip</span>):
        <div class="copy"><code id="inst-cmd">bash ${esc(installer || 'vps/agent/install-remote.sh')} ${target}</code><button type="button" class="sm" id="inst-copy">Sao chép</button></div>
        Script dùng quyền SSH sẵn có của bạn để: tạo user <span class="mono">panel</span> (chỉ vào bằng key của dashboard), cho phép
        <span class="mono">panel</span> chạy <b>đúng một lệnh</b> <span class="mono">sudo /usr/local/bin/vpsctl</span>, cài vpsctl.
        Không đụng cấu hình hay dịch vụ đang có trên VPS.</li>
      <li>Điền form bên dưới (host, cổng SSH thật của VPS, user <span class="mono">panel</span>) rồi lưu.</li>
    </ol>`;
  const f = $('#srvForm');
  if (!f.dataset.edit) f.querySelector('button[type=submit]').textContent = 'Lưu & kết nối thử';
}
$('#tab-add').addEventListener('click', async (e) => {
  if (e.target.id === 'key-create') { const r = await post('key-create'); toastResult(r); if (r.ok) { pubkey = r.pubkey; renderSetup(); } }
  if (e.target.id === 'inst-copy') navigator.clipboard.writeText($('#inst-cmd').textContent).then(() => toast('Đã sao chép'), () => toast('Trình duyệt chặn clipboard', 'bad'));
});
$('#srvForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const body = { name: f.name.value, host: f.host.value, port: +f.port.value, user: f.user.value };
  if (f.dataset.edit) Object.assign(body, { id: f.dataset.edit, update: true });
  const r = await post('server-save', body);
  if (!r.ok) { toastResult(r); return; }
  toast(r.out);
  delete f.dataset.edit; f.reset();
  await loadServers();
  show('server', r.id);
  const t = await post('server-test', { id: r.id });
  toastResult(t);
  if (t.ok) { await loadServers(); renderServer(); }
});

/* ---------- làm mới ---------- */
$('#reload').addEventListener('click', () => loadStatus());
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => { if ($('#auto').checked && !document.hidden && cur) loadStatus(); }, 30000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && cur && $('#auto').checked) loadStatus(); });

initManage({ cur: () => cur, status: () => (st?.ok ? st : st?.cached || null), reload: () => loadStatus() });
initApps({ cur: () => cur });
initMonitor({ cur: () => cur });
initBackup({ cur: () => cur });

(async () => {
  try { await loadServers(); } catch (e) { toast('Không tải được danh sách server: ' + e.message, 'bad'); }
  const h = location.hash.slice(1);
  const id = h.startsWith('srv=') ? h.slice(4) : null;
  if (id && servers.some((s) => s.id === id)) show('server', id);
  else if (h !== 'add' && servers.length) show('server', servers[0].id);
  else show('add');
  schedule();
})();
