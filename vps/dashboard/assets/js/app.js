/* VPS Portal: khung điều hướng (sidebar theo việc + địa chỉ #srv=…&p=…), trạng thái server (vpsctl status), thêm server. */
import { $, $$, ago, ask, esc, fmtBytes, fmtDur, get, level, pct, post, svcLabel, svcLevel, tag, toast, toastResult } from './core.js';
import { initManage, onStatus, resetServer, serviceActions, showSub, currentSub } from './manage.js';
import { fetchApps, initApps } from './apps.js';
import { initMonitor, resetMonitor } from './monitor.js';
import { initBackup, syncBackups } from './backup.js';
import { initOverview, overviewDesc } from './overview.js';
import { initAppPage, resetAppPage } from './apppage.js';
import { agentInfo, AGENT_MIN } from './agent.js';
import { icon } from './icons.js';
import { GLOBAL_PAGES, gitDeployHref, href as routeHref, parseHash } from './router.js';
import { fleetAge, fleetState, loadFleet, startFleetTimer } from './fleet.js';
import { initFleetPages } from './fleetpages.js';
import { initServers } from './servers.js';

let servers = [], pubkey = null, installer = null;
let cur = null;          // id server đang chọn (nhớ trong localStorage vps.srv, kể cả khi đang ở trang toàn bộ)
let st = null;           // trạng thái gần nhất { ok, ..., live, cached }
let netPrev = null;      // để tính tốc độ mạng giữa hai lần làm mới
let timer = null;
const appNames = {};     // id server → [{ name }] app đã biết, chỉ để dựng liên kết "Git & deploy"

/* localStorage có thể bị chặn (chế độ riêng tư): đọc/ghi không bao giờ ném lỗi */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* bỏ qua */ } },
};

const TITLES = { overview: 'Tổng quan', servers: 'Máy chủ & kết nối', alerts: 'Cảnh báo', jobs: 'Job', apps: 'Website & app', app: 'App',
  monitor: 'Giám sát', services: 'Dịch vụ', install: 'Cài phần mềm', backup: 'Backup', security: 'Bảo mật & kiểm kê' };

/* ---------- địa chỉ: #p=<trang toàn bộ> | #srv=<id>&p=<trang>[&app=<tên>&t=<tab>] (xem router.js) ---------- */
/** Địa chỉ một trang của server đang chọn; module nào cũng dùng qua ctx.href(trang, tên app). */
const href = (sub = 'overview', app = null, id = cur) => routeHref(sub, { srv: id, app });
const REROUTE = /^(#|#add|#(p|srv)=.*)$/;
function route() {
  const r = parseHash(location.hash);
  if (!servers.length) {
    selectServer(null);
    showSub('servers');
    renderSetup(); renderNav(); setTitle(); setMenu(false);
    return;
  }
  const known = (id) => servers.some((s) => s.id === id);
  const saved = store.get('vps.srv');
  const id = known(r.srv) ? r.srv : known(saved) ? saved : servers[0].id;
  store.set('vps.srv', id);
  const fresh = id !== cur;
  if (fresh) selectServer(id);
  if (r.page === 'app' && r.app) store.set('vps.lastApp.' + id, r.app);
  $('#page-primary').innerHTML = '';
  showSub(r.page, r.app, r.tab);
  if (GLOBAL_PAGES.includes(r.page) && fleetAge() > 10000) loadFleet(servers);   // trang toàn bộ: nạp mọi server (nạp gần đây thì dùng lại)
  if (r.page === 'servers') { renderSetup(); if (r.add) $('#srvForm').name.focus(); }
  if (fresh && r.page !== 'overview' && r.page !== 'apps') fetchApps();   // cần danh sách app cho liên kết Git & deploy
  renderNav();
  setTitle();
  setMenu(false);
}
window.addEventListener('hashchange', () => { if (location.hash === '' || REROUTE.test(location.hash)) route(); });

/* ---------- sidebar ---------- */
/** Mở / đóng menu xếp chồng trên đầu trang (chỉ có tác dụng dưới 820px, D-01); nút Menu báo trạng thái qua aria-expanded. */
function setMenu(open) {
  $('#sidebar').classList.toggle('open', open);
  $('#menubtn').setAttribute('aria-expanded', String(open));
}
$('#menubtn').addEventListener('click', () => setMenu(!$('#sidebar').classList.contains('open')));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const wasOpen = $('#sidebar').classList.contains('open');
  $('#srv-switch').open = false;
  $('#srv-menu').open = false;
  if (wasOpen) { setMenu(false); $('#menubtn').focus(); }
});

/** Chọn server làm việc (null: chưa có server nào). Đổi server thì xoá sạch trạng thái của server cũ. */
function selectServer(id) {
  cur = id;
  $('#srv-menu').hidden = !id;
  $('#srv-group').hidden = !id;
  if (id) {
    st = null; netPrev = null;
    resetServer(); resetMonitor(); resetAppPage(); renderNav(); renderServer(); loadStatus();
  } else {
    st = null;
    $('#srv-banner').hidden = true;
  }
}

/** Mô tả một câu cho từng trang; trang theo server nêu tên server đang chọn, trang toàn bộ nói về mọi server. */
const DESCS = {
  overview: () => (servers.length ? overviewDesc(fleetState(), servers) : 'Chưa có server nào, thêm server để bắt đầu.'),
  servers: () => 'Thêm server và chuẩn bị VPS để dashboard kết nối được.',
  alerts: () => 'Cảnh báo đang bật trên mọi server; quy tắc chỉnh ở Giám sát của từng server.',
  jobs: () => 'Việc chạy nền trên mọi server (cài đặt, deploy, backup).',
  apps: (n) => `Website và app chạy trên ${n}: trạng thái, deploy, log và cấu hình.`,
  app: (n, app) => `Chi tiết, deploy và cấu hình của ${app || 'app'} trên ${n}.`,
  monitor: (n) => `CPU, RAM, ổ đĩa và mạng của ${n} theo thời gian.`,
  services: (n) => `Dịch vụ hệ thống và cổng đang mở trên ${n}.`,
  install: (n) => `Cài PHP, cơ sở dữ liệu và runtime lên ${n}.`,
  backup: (n) => `Lịch backup và các bản đã tạo của ${n}.`,
  security: (n) => `Tình trạng bảo mật, kiểm tra bất thường và kiểm kê của ${n}.`,
};

function setTitle() {
  const s = servers.find((x) => x.id === cur);
  const sub = currentSub(), app = parseHash(location.hash).app;
  const form = $('#srvForm');
  const editing = sub === 'servers' && form.dataset.edit;
  const t = editing ? 'Sửa server ' + form.name.value : sub === 'app' && app ? app : TITLES[sub] || 'Tổng quan';
  $('#page-title').textContent = t;
  $('#page-desc').textContent = (DESCS[sub] || DESCS.overview)(s ? s.name : 'server', app);
  document.title = (s && sub !== 'servers' ? `${t} · ${s.name}` : t) + ' · VPS Portal';
}

/** Cập nhật liên kết của menu theo server đang chọn: trang toàn bộ nhớ server, "Git & deploy" theo D-05. */
function renderNav() {
  $$('#sidebar [data-page]').forEach((a) => {
    const p = a.dataset.page;
    a.href = p === 'git' ? gitDeployHref(cur, appNames[cur] ?? null, store.get('vps.lastApp.' + cur)) : routeHref(p, { srv: cur });
  });
  $('#nav-servers-n').textContent = servers.length || '';
  renderSwitch();
}

/* ---------- nút chọn server: biểu tượng trạng thái + tên + host:port ---------- */
const reach = {};   // id server → 'ok' | 'bad' (kết quả lần đo gần nhất trong phiên này)
const srvLevel = (s) => (s.id === cur ? (!st ? 'unk' : st.ok ? 'ok' : 'bad') : reach[s.id] || 'unk');
const srvAddr = (s) => `${s.host}:${s.port}`;
function renderSwitch() {
  const s = servers.find((x) => x.id === cur);
  $('#srv-switch-btn').innerHTML = s
    ? `${tag(srvLevel(s), '', 'Trạng thái kết nối tới server')}<span class="srv-t"><span class="srv-name">${esc(s.name)}</span><span class="srv-addr mono">${esc(srvAddr(s))}</span></span>${icon('chevron-down', 'chev')}`
    : `${icon('plus')}<span class="srv-t"><span class="srv-name">Chưa có server</span></span>`;
  // đổi server: giữ trang theo server đang mở (trừ trang một app cụ thể), ở lại trang toàn bộ nếu đang ở đó
  const page = currentSub() === 'app' ? 'apps' : currentSub();
  $('#srv-switch-pop').innerHTML = servers.map((x) => `<a class="srv-opt" href="${esc(routeHref(page, { srv: x.id }))}"${x.id === cur ? ' aria-current="true"' : ''}>
      ${tag(srvLevel(x), '')}<span class="srv-t"><span class="srv-name">${esc(x.name)}</span><span class="srv-addr mono">${esc(srvAddr(x))}</span></span></a>`).join('')
    + `<a class="srv-opt srv-add" id="srv-add" href="#add">${icon('plus')}<span class="srv-name">Thêm server</span></a>`;
}
$('#srv-switch').addEventListener('click', (e) => {
  if (!e.target.closest('a')) return;
  $('#srv-switch').open = false;
  if (e.target.closest('#srv-add') && location.hash === '#add') $('#srvForm').name.focus();   // đã ở #add thì hashchange không bắn
});

/* danh sách app của server đang chọn: chỉ nhớ tên để dựng liên kết Git & deploy (app nằm ở Website & app) */
document.addEventListener('vps:apps', (e) => {
  if (!cur) return;
  appNames[cur] = e.detail.map((a) => ({ name: a.name }));
  renderNav();
});
document.addEventListener('vps:alerts', (e) => {
  const n = e.detail;
  const c = $('#nav-alerts');
  c.hidden = !n;
  c.textContent = n;
  c.title = n + ' cảnh báo đang có';
});
document.addEventListener('vps:sub', setTitle);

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
  $('#stamp').textContent = r.ok ? `Cập nhật ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}` : 'Mất kết nối';
  $('#stamp').title = r.ok ? `vpsctl trả lời trong ${r._ms} ms` : '';
}

const curStatus = () => (st?.ok ? st : st?.cached || null);

function renderServer() {
  const s = servers.find((x) => x.id === cur);
  if (!s) return;
  const d = curStatus();
  const ai = agentInfo(d);
  // phiên bản vừa đo được thay bản lưu trong danh sách để nhãn ở bộ chọn server không cũ
  if (st?.ok && s.last?.version !== st.version) { s.last = { ...(s.last || {}), version: st.version, types: st.types ?? null }; renderNav(); }
  const ban = $('#srv-banner');
  if (st && !st.ok) {
    ban.hidden = false;
    ban.innerHTML = `${tag('bad', 'Không kết nối được')} <span style="white-space:pre-wrap">${esc(st.error)}</span>
      ${st.cached ? `<div class="muted small">Đang hiện số liệu lưu ${esc(ago(st.cached.time))}.</div>` : ''}`;
  } else if (st?.ok && ai.old) {
    // agent cũ: chỉ cảnh báo, không chặn thao tác nào
    ban.hidden = false;
    ban.innerHTML = `${tag('warn', 'Agent cũ')} vpsctl ${esc(ai.version || 'không rõ')} cũ hơn bản dashboard cần (≥ ${esc(AGENT_MIN)}).
      Chức năng mới (Còn sót, khoá thao tác…) có thể báo lỗi. Cập nhật:
      <code class="mono small">bash ${esc(installer || 'vps/agent/install-remote.sh')} root@${esc(s.host)}</code>`;
  } else ban.hidden = true;

  if (st) reach[s.id] = st.ok ? 'ok' : 'bad';
  renderSwitch();
  $('#srv-menu-pop').innerHTML = `<div class="kv small">
      <div>Trạng thái</div><div>${!st ? tag('unk', 'đang kết nối') : st.ok ? tag('ok', 'đã kết nối') : tag('bad', 'không kết nối được')}</div>
      ${d ? `<div>Hệ điều hành</div><div>${esc(d.os.name)}</div><div>Chạy được</div><div>${esc(fmtDur(d.uptime))}</div>` : ''}
      <div>SSH</div><div class="mono">${esc(s.user)}@${esc(s.host)}:${esc(s.port)}</div>
      <div>Host key</div><div class="mono">${s.fingerprint ? esc(s.fingerprint) : '<span class="muted">chưa kết nối lần nào</span>'}</div>
      ${d ? `<div>Hostname</div><div class="mono">${esc(d.os.hostname)}</div>
      <div>Máy</div><div>${esc(d.os.arch)} · kernel <span class="mono">${esc(d.os.kernel)}</span>${d.os.virt ? ' · ' + esc(d.os.virt) : ''}</div>
      <div>vpsctl</div><div><span class="mono">${esc(ai.version || 'không rõ')}</span> · loại app: ${esc(ai.types.join(', ') || 'không rõ')}${ai.old ? ' ' + tag('warn', 'cũ') : ''}</div>` : ''}</div>
    <div class="menu-actions">
      <button type="button" data-act="test">Kiểm tra kết nối</button>
      <button type="button" data-act="edit">Sửa thông tin kết nối</button>
      ${s.fingerprint ? '<button type="button" data-act="forget" title="Dùng khi cài lại VPS (host key đổi)">Quên host key…</button>' : ''}
      <button type="button" class="danger" data-act="delete">Xóa khỏi dashboard…</button></div>`;

  if (!d) {
    $('#kpis').innerHTML = `<div class="muted">${st ? 'Chưa có số liệu.' : 'đang tải…'}</div>`;
    ['#c-services', '#c-security', '#c-ports'].forEach((q) => { $(q).innerHTML = $(q).querySelector('h2').outerHTML + '<div class="muted">–</div>'; });
    return;
  }
  renderKpis(d);
  renderServices(d);
  renderSecurity(d);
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
  const bar = (p) => `<div class="kpi-bar" aria-hidden="true"><i class="${level(p)}" style="width:${p}%"></i></div>`;
  $('#kpis').innerHTML = [
    kpi('CPU', d.cpu.pct + '%', `${d.cpus} nhân · tải ${d.load.join(' / ')}${d.cpu.steal >= 5 ? ' ' + tag('warn', 'steal ' + d.cpu.steal + '%', 'Host của nhà cung cấp đang giành CPU') : ''}` + bar(d.cpu.pct), level(d.cpu.pct)),
    kpi('RAM', memP + '%', `${fmtBytes(m.used)} / ${fmtBytes(m.total)} · còn ${fmtBytes(m.available)}` + bar(memP), level(memP)),
    kpi('Swap', m.swap_total ? swapP + '%' : '–', (m.swap_total ? `${fmtBytes(m.swap_used)} / ${fmtBytes(m.swap_total)}` : tag('warn', 'chưa có swap', 'VPS 2GB nên có swap 2GB')) + bar(swapP), m.swap_total ? level(swapP) : ''),
    kpi('Ổ đĩa /', root ? diskP + '%' : '–', (root ? `${fmtBytes(root.used)} / ${fmtBytes(root.total)} · trống ${fmtBytes(root.free)}` : '') + bar(diskP), level(diskP)),
    kpi('Mạng', net, netSub),
  ].join('');
}

const ENABLED = { enabled: 'tự chạy', disabled: 'không tự chạy', static: 'theo dịch vụ khác', masked: 'bị chặn', 'enabled-runtime': 'tự chạy (tạm)' };
function renderServices(d) {
  const rows = d.services.map((s) => `<tr><td><b>${esc(s.unit.replace(/\.service$/, ''))}</b><div class="muted small">${esc(s.desc)}</div></td>
      <td>${tag(svcLevel(s), svcLabel(s))}${s.restarts ? ' ' + tag('warn', s.restarts + ' lần tự chạy lại') : ''}</td>
      <td class="small">${esc(ENABLED[s.enabled] || s.enabled)}</td>
      <td class="num">${s.mem != null ? fmtBytes(s.mem) : '–'}</td>
      <td class="num">${s.uptime != null ? fmtDur(s.uptime) : '–'}</td>
      <td>${serviceActions(s)}</td></tr>`).join('');
  const total = d.services.reduce((a, s) => a + (s.mem || 0), 0);
  $('#c-services').innerHTML = `<h2>Dịch vụ</h2><div class="scroll"><table>
    <tr><th>Dịch vụ</th><th>Trạng thái</th><th>Khi khởi động máy</th><th class="num">RAM</th><th class="num">Đã chạy</th><th></th></tr>${rows}
    <tr class="total"><td colspan="3">Tổng RAM các dịch vụ trên</td><td class="num"><b>${fmtBytes(total)}</b></td><td colspan="2"></td></tr></table></div>
    <p class="note">Reload nạp lại cấu hình, không gián đoạn. Restart hoặc dừng nginx, PHP, MySQL làm site gián đoạn nên luôn hỏi lại; nginx luôn được kiểm tra bằng <span class="mono">nginx -t</span> trước.</p>
    <div class="actions"><span class="muted small">Log hệ thống:</span>
      ${['nginx-error', 'nginx-access', 'mysql-error', 'syslog', 'auth', 'fail2ban'].map((f) => `<button type="button" class="sm" data-log-file="${f}">${f}</button>`).join('')}</div>`;
}

function renderSecurity(d) {
  const x = d.security, m = d.mem;
  const items = [
    [x.ssh_password ? 'bad' : 'ok', 'SSH đăng nhập bằng mật khẩu', x.ssh_password ? 'đang bật' : 'đã tắt', 'Nên tắt (PasswordAuthentication no) khi đã dùng key'],
    [x.ssh_root === 'yes' ? 'warn' : 'ok', 'SSH bằng root', x.ssh_root === 'prohibit-password' ? 'chỉ bằng key' : x.ssh_root === 'no' ? 'không cho phép' : x.ssh_root, ''],
    [x.ufw === 'active' ? 'ok' : 'warn', 'Tường lửa ufw', x.ufw === 'active' ? 'đang bật' : x.ufw ?? 'không rõ', 'Chỉ nên mở 22/80/443'],
    [m.swap_total ? 'ok' : 'warn', 'Swap', m.swap_total ? fmtBytes(m.swap_total) : 'chưa có', 'RAM 2GB: nên có swap 2GB, swappiness 10'],
    [x.reboot_required ? 'warn' : 'ok', 'Cần khởi động lại', x.reboot_required ? 'có (sau cập nhật kernel)' : 'không', ''],
  ];
  if (x.updates != null) items.push([x.security_updates ? 'warn' : 'ok', 'Gói chờ cập nhật', `${x.updates}${x.security_updates ? ` (${x.security_updates} bảo mật)` : ''}`, '']);
  $('#c-security').innerHTML = `<h2>Tình trạng bảo mật</h2><div class="kv">${items.map(([c, k, v, hint]) =>
    `<div>${esc(k)}</div><div>${tag(c, v, hint)}</div>`).join('')}</div>`;
}

function renderPorts(d) {
  const rows = d.ports.map((p) => `<tr><td class="mono">${esc(p.port)}/${esc(p.proto)}</td>
    <td class="mono">${esc(p.addr)}</td>
    <td>${p.public ? tag('warn', 'mở ra ngoài', 'Nghe trên mọi địa chỉ hoặc IP public') : tag('ok', 'chỉ nội bộ')}</td>
    <td>${esc(p.proc || '–')}${p.pid ? ` <span class="muted small">pid ${esc(p.pid)}</span>` : ''}</td></tr>`).join('');
  $('#c-ports').innerHTML = `<h2>Cổng đang mở</h2><div class="scroll"><table>
    <tr><th>Cổng</th><th>Địa chỉ</th><th>Phạm vi</th><th>Tiến trình</th></tr>${rows}</table></div>
    <p class="note">"Mở ra ngoài" chưa chắc truy cập được từ internet: còn tùy tường lửa (ufw, firewall của nhà cung cấp).</p>`;
}

/* ---------- menu ⋯ của server ---------- */
$('#srv-menu').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b || !cur) return;
  const s = servers.find((x) => x.id === cur);
  const a = b.dataset.act;
  if (a === 'test') {
    const r = await post('server-test', { id: cur });
    toastResult(r);
    if (r.ok) { await loadServers(); renderServer(); loadStatus(); }
  } else if (a === 'delete') {
    if (!(await ask({ title: `Xóa ${s.name} khỏi dashboard?`, danger: true, ok: 'Xóa khỏi dashboard', body: 'Chỉ xóa khỏi danh sách ở máy này. VPS không bị thay đổi: user panel, vpsctl, app đang chạy vẫn còn; thêm lại được bất cứ lúc nào.' }))) return;
    const r = await post('server-delete', { id: cur });
    toastResult(r);
    if (r.ok) { await loadServers(); cur = null; location.hash = servers.length ? routeHref('overview', { srv: servers[0].id }) : '#add'; route(); }
  } else if (a === 'forget') {
    if (!(await ask({ title: `Quên host key của ${s.host}?`, danger: true, ok: 'Quên host key', body: 'Lần kết nối tới sẽ tin host key mới mà không hỏi.', impact: ['Chỉ làm khi biết chắc VPS vừa được cài lại', 'Nếu không, host key đổi có thể là dấu hiệu bị giả mạo (MITM)'] }))) return;
    toastResult(await post('hostkey-forget', { id: cur }));
    await loadServers(); renderServer();
  } else if (a === 'edit') {
    const f = $('#srvForm');
    f.dataset.edit = s.id;
    f.name.value = s.name; f.host.value = s.host; f.port.value = s.port; f.user.value = s.user;
    f.querySelector('button[type=submit]').textContent = 'Lưu thay đổi';
    location.hash = routeHref('servers', { srv: s.id });
    route();
    f.name.focus();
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
$('#tab-server [data-pane=servers]').addEventListener('click', async (e) => {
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
  cur = null;
  location.hash = routeHref('overview', { srv: r.id });
  route();
  const t = await post('server-test', { id: r.id });
  toastResult(t);
  if (t.ok) { await loadServers(); renderServer(); }
});

/* ---------- làm mới ---------- */
$('#reload').addEventListener('click', () => {
  loadStatus();
  const r = parseHash();
  if (GLOBAL_PAGES.includes(currentSub())) loadFleet(servers);
  else if (currentSub() === 'app') document.dispatchEvent(new CustomEvent('vps:app-changed', { detail: r.app }));
  else if (currentSub() !== 'overview') showSub(currentSub(), r.app, r.tab);
});
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => { if ($('#auto').checked && !document.hidden && cur) loadStatus(); }, 30000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && cur && $('#auto').checked) loadStatus(); });

initManage({ cur: () => cur, status: curStatus, reload: () => loadStatus() });
initApps({ cur: () => cur, href: (sub, app) => href(sub, app), status: curStatus });
initAppPage({ cur: () => cur, href: (sub, app) => href(sub, app) });
initMonitor({ cur: () => cur });
initBackup({ cur: () => cur });
initOverview({ cur: () => cur, status: curStatus, href: (sub, app) => href(sub, app), servers: () => servers });
initFleetPages({ cur: () => cur, servers: () => servers });
initServers({ cur: () => cur, servers: () => servers, status: curStatus, href: (sub, app) => href(sub, app), installer: () => installer, reloadServers: loadServers });

(async () => {
  try { await loadServers(); } catch (e) { toast('Không tải được danh sách server: ' + e.message, 'bad'); }
  route();
  schedule();
  startFleetTimer(() => $('#auto').checked && GLOBAL_PAGES.includes(currentSub()));
})();
