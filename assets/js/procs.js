/* Dev Portal: tab Tác vụ & cổng — chạy dev server / worker của dự án (systemd user unit),
 * xem log trực tiếp, và danh sách cổng đang nghe (gộp check-ports.sh + cleanup-ports.sh). */
import { $, esc, get, post } from './core.js';

let procs = null, ports = null, filter = '';
let logUnit = null, logTimer = null, loading = false;

const visible = () => !$('#tab-procs').hidden && !document.hidden;
const ago = (t) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - t));
  return s < 60 ? `${s} giây` : s < 3600 ? `${Math.floor(s / 60)} phút` : s < 86400 ? `${Math.floor(s / 3600)} giờ` : `${Math.floor(s / 86400)} ngày`;
};
const CAT = {
  task: ['acc', 'tác vụ portal'], dev: ['ok', 'dev'], service: ['', 'dịch vụ'], editor: ['warn', 'editor'],
  docker: ['acc', 'docker'], system: ['bad', 'hệ thống'], other: ['', 'khác'], unknown: ['', 'user khác'],
};
const KIND = { server: 'server', worker: 'worker', once: 'chạy 1 lần' };

function stateTag(u) {
  if (u.state === 'active') return `<span class="tag ok">● đang chạy</span>`;
  if (u.state === 'activating' || u.state === 'deactivating') return `<span class="tag warn">${esc(u.state)}</span>`;
  if (u.status === 0) return '<span class="tag ok">✓ xong</span>';
  if (u.status != null) return `<span class="tag bad">✕ lỗi (mã ${u.status})</span>`;
  return '<span class="tag">đã dừng</span>';
}

function renderUnits() {
  const box = $('#c-units');
  if (!procs) return;
  $('#procs-note').hidden = procs.ready;
  $('#procs-note').textContent = 'Không tìm thấy systemd của user (/run/user/…/systemd). Bật systemd=true trong /etc/wsl.conf và linger: loginctl enable-linger $USER';
  const units = procs.units;
  box.innerHTML = `<h2>Tác vụ (${units.filter((u) => u.state === 'active').length} đang chạy)</h2>
    ${units.length ? `<div class="scroll"><table>
    <tr><th>Tác vụ</th><th>Trạng thái</th><th>Cổng</th><th class="num">Tiến trình</th><th></th></tr>
    ${units.map((u) => `<tr${u.unit === logUnit ? ' class="sel"' : ''}>
      <td><b>${esc(u.title)}</b><div class="muted mono small">${esc(u.unit)}</div></td>
      <td>${stateTag(u)}<div class="muted small">${u.since ? (u.state === 'active' ? 'chạy được ' : 'cách đây ') + ago(u.since) : ''}</div></td>
      <td>${u.ports.map((p) => `<a href="http://localhost:${p}" target="_blank" rel="noopener">:${p}</a>`).join(' ') || '<span class="muted">–</span>'}</td>
      <td class="num">${u.procs || '–'}</td>
      <td class="actions nowrap">
        <button type="button" class="sm" data-ulog="${esc(u.unit)}" data-title="${esc(u.title)}">Log</button>
        ${u.path && u.task ? `<button type="button" class="sm" data-pact="restart" data-path="${esc(u.path)}" data-task="${esc(u.task)}">${u.state === 'active' ? 'Khởi động lại' : 'Chạy lại'}</button>` : ''}
        ${u.state === 'active' || u.state === 'activating'
          ? `<button type="button" class="sm danger" data-pact="stop" data-unit="${esc(u.unit)}">Dừng</button>`
          : `<button type="button" class="sm" data-pact="forget" data-unit="${esc(u.unit)}" title="Xóa log và bỏ khỏi danh sách">Xóa</button>`}
      </td></tr>`).join('')}
    </table></div>` : '<div class="muted">Chưa có tác vụ nào. Chọn tác vụ ở mục bên dưới để chạy (npm run dev, php artisan serve, queue:work…).</div>'}
    <div class="muted small" style="margin-top:8px">Tác vụ chạy dưới dạng systemd user unit: vẫn chạy khi đóng trình duyệt hoặc restart php-fpm; dừng sẽ tắt cả cây tiến trình. Log: ~/.devportal/procs/</div>`;
}

function renderTasks() {
  const box = $('#c-tasks');
  if (!procs) return;
  const q = filter.toLowerCase();
  const items = procs.projects.filter((p) => !q || [p.name, p.group, p.label, ...p.tasks.map((t) => t.label)].join(' ').toLowerCase().includes(q));
  box.innerHTML = `<div class="chart-head"><h2>Chạy tác vụ của dự án</h2>
      <input type="search" id="task-q" placeholder="lọc dự án…" value="${esc(filter)}"></div>
    <div class="scroll"><table>
    <tr><th>Dự án</th><th>Tác vụ</th></tr>
    ${items.map((p) => {
      const groups = {};
      p.tasks.forEach((t) => { (groups[t.cwd] = groups[t.cwd] || []).push(t); });
      return `<tr><td style="width:28%"><b>${esc(p.name)}</b>${p.group ? ` <span class="muted">· ${esc(p.group)}</span>` : ''}
          <div class="muted small">${esc(p.label)}</div></td>
        <td>${Object.entries(groups).map(([cwd, ts]) => `<div class="taskrow">${cwd ? `<span class="muted mono small">${esc(cwd)}/</span>` : ''}
          ${ts.map((t) => {
            const on = t.state === 'active' || t.state === 'activating';
            const tip = (t.script ? t.script + ' · ' : '') + KIND[t.kind];
            return on
              ? `<span class="taskbtn on"><span class="dot ok"></span>${esc(t.label)} <button type="button" class="sm danger" data-pact="stop" data-unit="${esc(t.unit)}" title="Dừng">■</button><button type="button" class="sm" data-ulog="${esc(t.unit)}" data-title="${esc(p.name + ' · ' + t.label)}">log</button></span>`
              : `<button type="button" class="sm taskbtn${t.kind === 'once' ? ' once' : ''}" data-pact="start" data-path="${esc(p.path)}" data-task="${esc(t.id)}" title="${esc(tip)}">▶ ${esc(t.label)}</button>`;
          }).join('')}</div>`).join('')}</td></tr>`;
    }).join('') || '<tr><td colspan="2" class="muted">không có dự án nào có tác vụ (package.json scripts / artisan)</td></tr>'}
    </table></div>`;
}

function renderPorts() {
  const box = $('#c-portlist');
  if (!ports) return;
  box.innerHTML = `<h2>Cổng đang nghe (${ports.items.length})</h2>
    <div class="scroll"><table class="ports">
    <tr><th class="num">Cổng</th><th>Bind</th><th>Tiến trình</th><th>Loại</th><th>Thư mục / lệnh</th><th></th></tr>
    ${ports.items.map((r) => {
      const [cls, lab] = CAT[r.cat] || ['', r.cat];
      const scope = r.scope === 'all' ? '<span class="tag warn" title="Nghe trên mọi địa chỉ: máy khác trong mạng có thể truy cập">mọi IP</span>'
        : r.scope === 'local' ? '<span class="tag">localhost</span>' : '<span class="tag">riêng</span>';
      let act = '';
      if (r.cat === 'task' && r.unit) act = `<button type="button" class="sm danger" data-pact="stop" data-unit="${esc(r.unit)}">Dừng tác vụ</button>`;
      else if (r.killable) act = `<button type="button" class="sm" data-kill="TERM" data-port="${r.port}" data-pid="${r.pid}" data-name="${esc(r.comm)}">Dừng</button>
        <button type="button" class="sm danger" data-kill="KILL" data-port="${r.port}" data-pid="${r.pid}" data-name="${esc(r.comm)}" title="SIGKILL: dùng khi tiến trình bị treo">Kill -9</button>`;
      else if (r.cat === 'service') act = `<button type="button" class="sm" data-goto="services" title="${esc(r.unit || '')}">Tab Dịch vụ</button>`;
      const web = ['dev', 'task'].includes(r.cat) ? ` <a href="http://localhost:${r.port}" target="_blank" rel="noopener" class="small">mở</a>` : '';
      return `<tr>
        <td class="num mono"><b>${r.port}</b>${web}</td>
        <td>${scope}<div class="muted mono small">${esc(r.addrs.join(' '))}</div></td>
        <td>${r.pid ? `<span class="mono">${esc(r.comm)}</span> <span class="muted small">pid ${r.pid}${r.pids.length > 1 ? ` +${r.pids.length - 1}` : ''}</span>` : '<span class="muted">không xem được</span>'}
          <div class="muted small">${esc(r.user || '')}${r.unit ? ' · ' + esc(r.unit) : ''}</div></td>
        <td><span class="tag ${cls}">${esc(lab)}</span>${r.hint ? `<div class="muted small">${esc(r.hint)}</div>` : ''}</td>
        <td class="cmdcell">${r.project ? `<b>${esc(r.project)}</b> ` : ''}<span class="muted mono small">${esc(r.cwd || '')}</span>
          ${r.cmd ? `<div class="mono small cmd" title="${esc(r.cmd)}">${esc(r.cmd)}</div>` : ''}</td>
        <td class="actions nowrap">${act}</td></tr>`;
    }).join('')}
    </table></div>
    <div class="muted small" style="margin-top:8px">${ports.root ? '' : 'Tiến trình của user khác (mysql, root…) không xem được pid khi chạy không có root. '}Chỉ cho dừng tiến trình của bạn; dịch vụ systemd quản lý ở tab Dịch vụ. Cổng "mọi IP" có thể truy cập từ mạng LAN (WSL mirrored).</div>`;
}

export async function loadProcs() {
  if (loading) return;
  loading = true;
  try {
    [procs, ports] = await Promise.all([get('procs'), get('ports')]);
    renderUnits(); renderTasks(); renderPorts();
  } catch (e) {
    $('#c-units').innerHTML = `<h2>Tác vụ</h2><div class="err">${esc(e.message)}</div>`;
  } finally { loading = false; }
}

async function loadLog() {
  if (!logUnit) return;
  try {
    const r = await get('proc-log', '&unit=' + encodeURIComponent(logUnit));
    const pre = $('#ul-out');
    const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
    pre.textContent = r.log || '(chưa có log)';
    if ($('#ul-follow').checked && atEnd) pre.scrollTop = pre.scrollHeight;
  } catch (e) { /* thử lại lượt sau */ }
}
function openLog(unit, title) {
  logUnit = unit;
  $('#c-unitlog').hidden = false;
  $('#ul-title').textContent = 'Log: ' + title;
  $('#ul-out').textContent = 'đang tải…';
  loadLog().then(() => { $('#ul-out').scrollTop = $('#ul-out').scrollHeight; });
  clearInterval(logTimer);
  logTimer = setInterval(() => { if (visible()) loadLog(); }, 2000);
  renderUnits();
  $('#c-unitlog').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function closeLog() {
  logUnit = null;
  clearInterval(logTimer);
  $('#c-unitlog').hidden = true;
  renderUnits();
}

async function procAct(b) {
  const d = b.dataset;
  if (d.pact === 'stop' && !confirm('Dừng tác vụ này?')) return;
  b.disabled = true;
  const r = await post('proc', { action: d.pact, path: d.path, task: d.task, unit: d.unit });
  if (!r.ok) {
    b.disabled = false;
    document.dispatchEvent(new CustomEvent('dp-result', { detail: { title: 'Tác vụ', r } }));
    return;
  }
  if ((d.pact === 'start' || d.pact === 'restart') && r.unit) openLog(r.unit, b.closest('tr')?.querySelector('b')?.textContent + ' · ' + (b.textContent.replace(/^▶\s*/, '').trim()));
  if (d.pact === 'forget' && d.unit === logUnit) closeLog();
  setTimeout(loadProcs, 800);
}

async function kill(b) {
  const d = b.dataset;
  const msg = d.kill === 'KILL'
    ? `Kill -9 tiến trình ${d.name} (pid ${d.pid}) đang giữ cổng ${d.port}? Tiến trình không kịp dọn dẹp.`
    : `Dừng tiến trình ${d.name} (pid ${d.pid}) đang giữ cổng ${d.port}?`;
  if (!confirm(msg)) return;
  b.disabled = true;
  const r = await post('port-kill', { port: +d.port, pid: +d.pid, sig: d.kill });
  if (!r.ok || r.alive) document.dispatchEvent(new CustomEvent('dp-result', { detail: { title: `Cổng ${d.port}`, r } }));
  loadProcs();
}

export function initProcs() {
  document.querySelector('#nav a[data-tab="procs"]').addEventListener('click', loadProcs);
  if ((location.hash || '').slice(1) === 'procs') loadProcs();
  document.addEventListener('dp-tick', () => { if (visible()) loadProcs(); });
  document.addEventListener('dp-reload', () => { if (visible()) loadProcs(); });
  $('#ul-close').addEventListener('click', closeLog);
  document.addEventListener('input', (e) => {
    if (e.target.id !== 'task-q') return;
    filter = e.target.value;
    const pos = e.target.selectionStart;
    renderTasks();
    const q = $('#task-q'); q.focus(); q.setSelectionRange(pos, pos);
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !b.closest('#tab-procs')) return;
    if (b.dataset.pact) procAct(b);
    else if (b.dataset.ulog) openLog(b.dataset.ulog, b.dataset.title);
    else if (b.dataset.kill) kill(b);
    else if (b.dataset.goto) document.querySelector(`#nav a[data-tab="${b.dataset.goto}"]`).click();
  });
}
