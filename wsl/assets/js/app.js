import { $, $$, TOKEN, esc, fmtBytes, fmtDur, num, pct, level, get, post } from './core.js';
import { renderDashboard, initDashboard, refreshSiteMon } from './dashboard.js';
import { renderAlerts, initAlerts } from './alerts.js';
import { initSettings, getPoll } from './settings.js';
import { initNginx } from './nginx.js';
import { initProjects } from './projects.js';
import { initProcs } from './procs.js';
import { initDisk } from './disk.js';
import { initLaravel } from './laravel.js';
import { initDb } from './db.js';

let live = null, stat = null;
const ctl = () => !!(stat && stat.ctl);

/* ---------- hộp thoại kết quả / theo dõi job ---------- */
const con = $('#con');
let jobTimer = null;
function openCon(title, extraHtml = '') {
  clearInterval(jobTimer);
  $('#con-title').textContent = title;
  $('#con-extra').innerHTML = extraHtml;
  $('#con-out').textContent = '';
  $('#con-status').textContent = '';
  if (!con.open) con.showModal();
}
$('#con-close').addEventListener('click', () => { clearInterval(jobTimer); con.close(); });
con.addEventListener('close', () => { clearInterval(jobTimer); refreshStatic(); refreshLive(); document.dispatchEvent(new Event('dp-con-closed')); });
/* module khác mở hộp thoại job / kết quả qua sự kiện (tránh import vòng) */
document.addEventListener('dp-job', (e) => followJob(e.detail.id, e.detail.title));
document.addEventListener('dp-result', (e) => showResult(e.detail.title, e.detail.r));

function showResult(title, r) {
  openCon(title);
  const text = r.out ?? r.error ?? '';
  $('#con-out').textContent = text || (r.ok ? '✔ Xong.' : 'Thất bại.');
  $('#con-status').innerHTML = r.ok ? '<span class="tag ok">thành công</span>' : '<span class="tag bad">lỗi</span>';
}

function followJob(id, title, extraHtml = '') {
  openCon(title, extraHtml);
  $('#con-status').textContent = 'đang chạy…';
  const tick = async () => {
    try {
      const j = await get('job', '&id=' + encodeURIComponent(id));
      const pre = $('#con-out');
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
      pre.textContent = j.log || '';
      if (atBottom) pre.scrollTop = pre.scrollHeight;
      if (j.done) {
        clearInterval(jobTimer);
        $('#con-status').innerHTML = j.code === 0 ? '<span class="tag ok">hoàn tất</span>' : `<span class="tag bad">lỗi (mã ${j.code})</span>`;
      }
    } catch (e) { $('#con-status').textContent = 'mất kết nối, đang thử lại…'; }
  };
  tick();
  jobTimer = setInterval(tick, 1500);
}

/* chạy một hành động rồi hiển thị: job (theo dõi) hoặc kết quả ngay */
async function run(title, act, body, extraHtml = '') {
  const r = await post(act, body);
  if (r.job) { followJob(r.job, title, extraHtml); return r; }
  showResult(title, r);
  return r;
}

/* ---------- Tab ---------- */
function showTab(name) {
  if (!document.getElementById('tab-' + name)) name = 'overview';
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === name));
  const a = document.querySelector(`#nav a[data-tab="${name}"] span`);
  $('#page-title').textContent = a ? a.textContent : 'Dev Portal';
  document.title = (a ? a.textContent + ' · ' : '') + 'Dev Portal';
  history.replaceState(null, '', '#' + name);
  setSidebar(false);
}
/* sidebar trượt ra trên màn hình hẹp */
function setSidebar(open) {
  document.body.classList.toggle('nav-open', open);
  $('#scrim').hidden = !open;
}
$('#menubtn').addEventListener('click', () => setSidebar(!document.body.classList.contains('nav-open')));
$('#scrim').addEventListener('click', () => setSidebar(false));
$('#nav').addEventListener('click', (e) => { const a = e.target.closest('a[data-tab]'); if (a) showTab(a.dataset.tab); });

/* ---------- Render: tổng quan ---------- */
function meter(label, used, total) {
  const p = pct(used, total);
  return `<div class="meter"><div class="row"><span>${esc(label)}</span><span class="muted">${fmtBytes(used)} / ${fmtBytes(total)} (${p}%)</span></div>
    <div class="track"><div class="fill ${level(p)}" style="width:${p}%"></div></div></div>`;
}
function renderSystem() {
  const s = live.system;
  $('#host').textContent = `${s.hostname} · ${s.user}`;
  $('#c-system').innerHTML = `<h2>Hệ thống</h2>
    ${meter('RAM của WSL', s.mem_used, s.mem_total)}
    ${s.swap_total ? meter('Swap', s.swap_used, s.swap_total) : ''}
    ${meter('Ổ đĩa /', s.disk_total - s.disk_free, s.disk_total)}
    <div class="kv">
      <div>Tải (1/5/15 phút)</div><div>${s.load.map((x) => x.toFixed(2)).join(' / ')} <span class="muted">(${s.cpus} CPU)</span></div>
      <div>Uptime WSL</div><div>${fmtDur(s.uptime)}</div>
      <div>Hệ điều hành</div><div>${esc(s.os)}</div>
      <div>Kernel</div><div class="mono">${esc(s.kernel)}</div>
    </div>`;
  $('#c-top').innerHTML = `<h2>Tiến trình dùng nhiều RAM</h2>
    <table><tr><th>Tiến trình</th><th class="num">PID</th><th class="num">RAM</th></tr>
    ${s.top.map((p) => `<tr><td class="mono">${esc(p.name)}</td><td class="num muted">${p.pid}</td><td class="num">${fmtBytes(p.rss)}</td></tr>`).join('')}
    </table>`;
}
function renderPorts() {
  $('#c-ports').innerHTML = `<h2>Cổng đang nghe</h2><table>
    <tr><th>Cổng</th><th>Dịch vụ</th><th>Trạng thái</th><th>Bind</th></tr>
    ${live.ports.map((p) => {
      const warn = p.listening && p.exposed && (p.port === 3306 || p.port === 6379);
      return `<tr><td class="mono">${p.port}</td><td>${esc(p.name)}</td>
        <td><span class="dot ${p.listening ? 'ok' : 'bad'}"></span>${p.listening ? 'đang nghe' : 'không nghe'}</td>
        <td class="mono ${warn ? 'err' : 'muted'}">${esc(p.bind.join(', ') || '–')}${warn ? ' ⚠ mở ra ngoài' : ''}</td></tr>`;
    }).join('')}</table>`;
}
function renderMysql() {
  const m = live.mysql;
  if (!m.ok) {
    $('#c-mysql').innerHTML = `<h2>MySQL</h2><div class="err">Không kết nối được: ${esc(m.error)}</div><div class="muted" style="margin-top:6px">Kiểm tra MYSQL_USER / MYSQL_PASS ở đầu file index.php.</div>`;
    $('#c-dbs').innerHTML = `<h2>Database</h2><div class="err">MySQL chưa sẵn sàng: ${esc(m.error)}</div>`;
    return;
  }
  $('#c-mysql').innerHTML = `<h2>MySQL</h2><div class="kv">
      <div>Phiên bản</div><div class="mono">${esc(m.version)}</div>
      <div>Uptime</div><div>${fmtDur(m.uptime)}</div>
      <div>Kết nối</div><div>${m.connections} / ${m.max_conn}</div>
      <div>Truy vấn</div><div>${num(m.queries)} <span class="muted">(chậm: ${num(m.slow)})</span></div>
      <div>Database</div><div>${m.databases.length}</div></div>`;
  $('#c-dbs').innerHTML = `<h2>Database</h2><div class="scroll"><table>
    <tr><th>Tên</th><th class="num">Bảng</th><th class="num">Dung lượng</th><th></th></tr>
    ${m.databases.map((d) => `<tr><td class="mono">${esc(d.name)}</td><td class="num">${d.tables_count}</td>
      <td class="num">${Number(d.mb).toLocaleString('vi-VN')} MB</td>
      <td><div class="actions"><button class="sm" data-act="db-backup" data-name="${esc(d.name)}">Sao lưu</button>
      <button class="sm danger" data-act="db-drop" data-name="${esc(d.name)}">Xóa</button></div></td></tr>`).join('')
      || '<tr><td colspan="4" class="muted">chưa có database</td></tr>'}
    </table></div><div class="muted" style="margin-top:8px">File sao lưu lưu ở ~/backup.</div>`;
}
function renderRedis() {
  const r = live.redis;
  if (!r.ok) { $('#c-redis').innerHTML = `<h2>Redis</h2><div class="err">${esc(r.error)}</div>`; return; }
  $('#c-redis').innerHTML = `<h2>Redis</h2><div class="kv">
    <div>Phiên bản</div><div class="mono">${esc(r.version)} <span class="muted">(${esc(r.role)})</span></div>
    <div>Uptime</div><div>${fmtDur(r.uptime)}</div>
    <div>RAM</div><div>${fmtBytes(r.memory)}${r.maxmem ? ` / ${fmtBytes(r.maxmem)}` : ' <span class="muted">(không giới hạn)</span>'}</div>
    <div>Số key</div><div>${num(r.keys)}</div>
    <div>Client</div><div>${r.clients}</div>
    <div>Tốc độ</div><div>${r.ops} lệnh/giây <span class="muted">(tổng ${num(r.commands)})</span></div></div>`;
}

/* ---------- Render: dịch vụ ---------- */
function renderServices() {
  const ver = (stat && stat.versions) || {};
  const dis = ctl() ? '' : ' disabled';
  $('#c-services').innerHTML = `<h2>Dịch vụ</h2><div class="scroll"><table>
    <tr><th>Dịch vụ</th><th>Phiên bản</th><th>Trạng thái</th><th>Tự chạy</th><th class="num">RAM</th><th>Thao tác</th></tr>
    ${live.services.map((s) => {
      const cls = !s.installed ? '' : s.state === 'active' ? 'ok' : s.state === 'activating' ? 'warn' : 'bad';
      const text = !s.installed ? 'chưa cài' : s.state + (s.sub && s.sub !== s.state ? ` (${s.sub})` : '');
      const u = esc(s.unit);
      const running = s.state === 'active';
      const can = s.installed ? '' : ' disabled';
      const reload = (s.unit === 'nginx' || s.unit.endsWith('-fpm'))
        ? `<button class="sm"${dis}${can} data-svc="reload" data-unit="${u}">Reload</button>` : '';
      return `<tr><td><span class="dot ${cls}"></span><b>${esc(s.label)}</b><div class="muted mono">${u}</div></td>
        <td class="mono">${esc(ver[s.unit] || '–')}</td>
        <td>${esc(text)}</td>
        <td class="muted">${esc(s.enabled || '–')}</td>
        <td class="num">${s.memory != null ? fmtBytes(s.memory) : '–'}</td>
        <td><div class="actions">
          ${running ? `<button class="sm"${dis}${can} data-svc="restart" data-unit="${u}">Restart</button><button class="sm danger"${dis}${can} data-svc="stop" data-unit="${u}">Stop</button>`
                    : `<button class="sm"${dis}${can} data-svc="start" data-unit="${u}">Start</button>`}
          ${reload}
          <button class="sm"${dis}${can} data-svc="${s.enabled === 'enabled' ? 'disable' : 'enable'}" data-unit="${u}">${s.enabled === 'enabled' ? 'Tắt tự chạy' : 'Bật tự chạy'}</button>
        </div></td></tr>`;
    }).join('')}</table></div>`;
}

/* ---------- Render: tĩnh (site, PHP, Node, công cụ, log) ---------- */
function phpOptions(selected, withDefault) {
  const vs = (stat?.php?.versions || []).map((v) => v.version);
  return (withDefault ? `<option value="default">PHP mặc định</option>` : '')
    + vs.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>PHP ${esc(v)}</option>`).join('');
}

function renderStatic() {
  if (!stat) return;
  const dis = ctl() ? '' : ' disabled';
  const warn = $('#ctlwarn');
  warn.hidden = ctl();
  warn.innerHTML = ctl() ? '' : '<b>Chưa cài devctl.</b> Hiện chỉ xem được; các nút thao tác (dịch vụ, PHP, apt…) bị tắt. Chạy trong WSL: <span class="mono">sudo bash install.sh</span>';

  /* site */
  const s = stat.sites;
  $('#sitesdir').textContent = s.base;
  $('#t-sites').className = '';
  $('#t-sites').innerHTML = `<div class="scroll"><table>
    <tr><th>Site</th><th>Giám sát</th><th>Laravel</th><th>PHP</th><th>Git</th><th>APP_ENV</th><th>Tình trạng</th><th>Thao tác</th></tr>
    ${s.items.map((i) => {
      const flags = [];
      if (!i.public) flags.push('<span class="tag warn">không có public/index.php</span>');
      if (!i.vendor) flags.push('<span class="tag warn">chưa composer install</span>');
      if (i.owner_issue) flags.push('<span class="tag bad">file thuộc user khác</span>');
      if (i.debug === 'true' && i.env && i.env !== 'local') flags.push('<span class="tag bad">APP_DEBUG=true</span>');
      const n = esc(i.name);
      return `<tr><td><a href="${esc(i.url)}" target="_blank" rel="noopener">${n}</a></td>
        <td data-mon="${n}"><span class="muted">–</span></td>
        <td class="mono">${esc(i.laravel || '–')}</td>
        <td><select data-sitephp="${n}"${dis}>${phpOptions(i.php || 'default', true).replace('value="default">PHP mặc định', `value="default">mặc định${s.default_php ? ' (' + esc(s.default_php) + ')' : ''}`)}</select></td>
        <td class="mono">${esc(i.branch || '–')}</td>
        <td>${esc(i.env || '–')}</td>
        <td>${flags.join('') || '<span class="tag ok">ổn</span>'}</td>
        <td><div class="actions">
          ${i.has_log ? `<button class="sm" data-sitelog="${n}">Log</button>` : ''}
          ${i.owner_issue ? `<button class="sm"${dis} data-sitechown="${n}">Sửa quyền</button>` : ''}
          <button class="sm danger" data-sitetrash="${n}">Xóa</button>
        </div></td></tr>`;
    }).join('') || '<tr><td colspan="8" class="muted">chưa có site nào</td></tr>'}
    </table></div>`;
  const sel = $('#sf-php'); const keep = sel.value;
  sel.innerHTML = phpOptions('default', true); if (keep) sel.value = keep;

  /* PHP */
  const p = stat.php;
  const installed = new Set(p.versions.map((v) => v.version));
  const pi = $('#pi-ver'); const keepPi = pi.value;
  pi.innerHTML = p.installable.filter((v) => !installed.has(v)).map((v) => `<option value="${v}">PHP ${v}</option>`).join('') || '<option value="">đã cài hết</option>';
  if (keepPi) pi.value = keepPi;
  $('#c-phpv').innerHTML = `<h2>Các bản PHP</h2>` + (p.versions.map((v) => `
    <div class="pcard"><h3>PHP ${esc(v.version)} <span class="muted mono">${esc(v.full || '')}</span>
      ${v.default ? '<span class="tag acc">mặc định</span>' : `<button class="sm"${dis} data-phpdefault="${esc(v.version)}">Đặt làm mặc định</button>`}
      ${v.fpm ? `<span class="tag ${v.fpm === 'active' ? 'ok' : 'bad'}">FPM ${esc(v.fpm)}</span>` : '<span class="tag">không có FPM</span>'}</h3>
      <div class="form" style="margin-bottom:8px">
        <select data-inikey="${esc(v.version)}">${p.ini_keys.map((k) => `<option value="${esc(k)}">${esc(k)}${v.ini[k] ? ' = ' + esc(v.ini[k]) : ''}</option>`).join('')}</select>
        <input type="text" data-inival="${esc(v.version)}" placeholder="giá trị mới (vd 512M)" style="min-width:150px">
        <button class="sm"${dis} data-iniapply="${esc(v.version)}">Áp dụng (fpm + cli)</button>
      </div>
      <div class="muted" style="font-size:12px">Extension (bấm để cài hoặc gỡ):</div>
      <div class="chips">${v.ext.map((e) => `<button class="tag ${e.on ? 'ok' : ''}"${dis} data-ext="${esc(e.name)}" data-extver="${esc(v.version)}" data-exton="${e.on ? 1 : 0}">${e.on ? '' : '+ '}${esc(e.name)}</button>`).join('')}</div>
    </div>`).join('') || '<div class="muted">Chưa tìm thấy PHP nào.</div>');

  /* Node */
  const nd = stat.node;
  $('#c-node').innerHTML = `<h2>Node.js (fnm)</h2>` + (nd.fnm ? `
    <form class="form" id="nodeForm"><input type="text" id="nd-ver" placeholder="22 hoặc lts-latest" required style="min-width:150px"><button class="primary" type="submit">Cài</button></form>
    <table><tr><th>Phiên bản</th><th></th></tr>
    ${nd.versions.map((v) => `<tr><td class="mono">v${esc(v.version)} ${v.default ? '<span class="tag acc">mặc định</span>' : ''}</td>
      <td>${v.default ? '' : `<button class="sm" data-nodedefault="${esc(v.version)}">Đặt mặc định</button>`}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">chưa cài phiên bản nào</td></tr>'}
    </table>` : '<div class="muted">Chưa cài fnm: <span class="mono">curl -fsSL https://fnm.vercel.app/install | bash</span></div>');

  $('#c-tools').innerHTML = `<h2>Công cụ</h2><table><tr><th>Tên</th><th>Phiên bản</th><th>Đường dẫn</th></tr>
    ${stat.tools.map((t) => `<tr><td><span class="dot ${t.path ? 'ok' : 'bad'}"></span>${esc(t.name)}</td>
      <td class="mono">${esc(t.version || (t.path ? '?' : 'không tìm thấy'))}</td>
      <td class="muted mono">${esc(t.path || '')}</td></tr>`).join('')}</table>`;

  /* log */
  const ls = $('#lg-src'); const keepL = ls.value;
  ls.innerHTML = Object.entries(stat.logs).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('')
    + s.items.filter((i) => i.has_log).map((i) => `<option value="site:${esc(i.name)}">Laravel: ${esc(i.name)}</option>`).join('');
  if (keepL) ls.value = keepL;
}

/* ---------- Làm mới ---------- */
async function refreshLive() {
  try {
    live = await get('live');
    renderSystem(); renderPorts(); renderServices(); renderMysql(); renderRedis(); renderDashboard(live); renderAlerts(live.alerts || []);
    $('#stamp').textContent = 'cập nhật ' + new Date(live.time * 1000).toLocaleTimeString('vi-VN');
    document.dispatchEvent(new Event('dp-tick'));
  } catch (e) { $('#stamp').textContent = 'lỗi: ' + e.message; }
}
async function refreshStatic() {
  try { stat = await get('static'); renderStatic(); refreshSiteMon(); if (live) renderServices(); } catch (e) { /* bỏ qua */ }
}
let timer = null;
function schedule() {
  $('#poll-label').textContent = getPoll() + 's';
  clearInterval(timer);
  if ($('#auto').checked && !document.hidden) timer = setInterval(refreshLive, getPoll() * 1000);
}
document.addEventListener('dp-poll', schedule);
// tab trình duyệt bị ẩn: dừng hỏi máy chủ, hiện lại thì làm mới ngay
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshLive(); schedule(); });

/* ---------- Sự kiện ---------- */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;

  if (d.svc) {
    if ((d.svc === 'stop' || d.svc === 'restart') && !confirm(`${d.svc} ${d.unit}?`)) return;
    await run(`${d.svc} ${d.unit}`, 'service', { unit: d.unit, action: d.svc });
  } else if (d.act === 'db-backup') {
    run('Sao lưu ' + d.name, 'db-backup', { name: d.name });
  } else if (d.act === 'db-drop') {
    const c = prompt(`XÓA database "${d.name}" vĩnh viễn?\nGõ lại đúng tên để xác nhận:`);
    if (c === null) return;
    const r = await post('db-drop', { name: d.name, confirm: c });
    showResult('Xóa database ' + d.name, r);
  } else if (d.sitetrash) {
    if (!confirm(`Chuyển site "${d.sitetrash}" vào thùng rác (~/.devportal/trash)?\nDatabase không bị xóa.`)) return;
    showResult('Xóa site ' + d.sitetrash, await post('site-trash', { name: d.sitetrash }));
  } else if (d.sitechown) {
    showResult('Sửa quyền ' + d.sitechown, await post('site-chown', { name: d.sitechown }));
  } else if (d.sitelog) {
    showTab('logs'); $('#lg-src').value = 'site:' + d.sitelog; loadLog();
  } else if (d.phpdefault) {
    if (!confirm(`Đặt PHP ${d.phpdefault} làm mặc định (CLI và các site chưa chọn riêng)?`)) return;
    showResult('PHP mặc định ' + d.phpdefault, await post('php-default', { version: d.phpdefault }));
  } else if (d.iniapply) {
    const key = $(`[data-inikey="${d.iniapply}"]`).value;
    const val = $(`[data-inival="${d.iniapply}"]`).value.trim();
    if (!val) { alert('Nhập giá trị mới.'); return; }
    run(`php.ini ${d.iniapply}: ${key} = ${val}`, 'php-ini', { version: d.iniapply, key, value: val });
  } else if (d.ext) {
    const on = d.exton === '1';
    if (!confirm(`${on ? 'Gỡ' : 'Cài'} extension ${d.ext} cho PHP ${d.extver}?`)) return;
    run(`${on ? 'Gỡ' : 'Cài'} ${d.ext} (PHP ${d.extver})`, 'php-ext', { version: d.extver, ext: d.ext, action: on ? 'remove' : 'install' });
  } else if (d.nodedefault) {
    run('Node mặc định ' + d.nodedefault, 'node', { action: 'default', version: d.nodedefault });
  }
});

document.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-sitephp]');
  if (!sel) return;
  const r = await post('site-php', { name: sel.dataset.sitephp, version: sel.value });
  showResult(`PHP cho ${sel.dataset.sitephp}`, r);
});

document.addEventListener('submit', async (e) => {
  // form trong <dialog method="dialog"> phải được submit bình thường để hộp thoại tự đóng
  if (e.target.method === 'dialog') return;
  e.preventDefault();
  const id = e.target.id;
  if (id === 'siteForm') {
    const name = $('#sf-name').value.trim();
    const type = $('#sf-type').value;
    const r = await post('site-create', {
      name, type, git_url: $('#sf-git').value.trim(), create_db: $('#sf-db').checked, php: $('#sf-php').value,
      group: $('#sf-group').value,
    });
    if (!r.ok) { showResult('Tạo site ' + name, r); return; }
    const extra = (r.hosts ? `<div class="muted">Thêm vào hosts của Windows (PowerShell quyền Admin), rồi mở <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>:</div>
      <div class="copy"><code id="hostcmd">${esc(r.hosts)}</code><button type="button" class="sm" onclick="navigator.clipboard.writeText(document.getElementById('hostcmd').textContent)">Sao chép</button></div>`
      : `<div>Mở <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a> (không cần sửa file hosts).</div>`) + `${r.warn ? `<div class="err">${esc(r.warn)}</div>` : ''}${r.note ? `<div class="muted">${esc(r.note)}</div>` : ''}`;
    if (r.job) followJob(r.job, 'Tạo site ' + name, extra);
    else { showResult('Tạo site ' + name, { ok: true, out: '✔ Đã tạo ' + name }); $('#con-extra').innerHTML = extra; }
    $('#siteForm').reset(); syncSiteForm();
  } else if (id === 'dbForm') {
    const name = $('#db-name').value.trim();
    const r = await post('db-create', { name });
    showResult('Tạo database ' + name, r);
    if (r.ok) $('#dbForm').reset();
  } else if (id === 'phpInstallForm') {
    const v = $('#pi-ver').value;
    if (!v) return;
    if (!confirm(`Cài PHP ${v}? (apt, có thể mất vài phút)`)) return;
    run('Cài PHP ' + v, 'php-install', { version: v });
  } else if (id === 'nodeForm') {
    const v = $('#nd-ver').value.trim();
    if (v) run('Cài Node ' + v, 'node', { action: 'install', version: v });
  }
});

/* form tạo dự án: hiện ô git / nhóm thư mục / PHP / database theo loại */
function syncSiteForm() {
  const t = $('#sf-type').value;
  const wild = t === 'laravel' || t === 'php';
  $('#sf-git').style.display = t === 'git' ? '' : 'none';
  $('#sf-group').style.display = wild ? 'none' : '';
  $('#sf-php').style.display = wild ? '' : 'none';
  $('#sf-db').closest('label').style.display = t.startsWith('vite') ? 'none' : '';
  // gợi ý nhóm theo loại (wordpress/, vuejs/…)
  const want = t === 'wordpress' ? 'wordpress' : t.startsWith('vite') ? ['vuejs', 'reactjs', 'react', 'js'] : null;
  if (want) {
    const opt = [...$('#sf-group').options].find((o) => [].concat(want).includes(o.value));
    if (opt) $('#sf-group').value = opt.value;
  }
}
$('#sf-type').addEventListener('change', syncSiteForm);
document.addEventListener('dp-groups', (e) => {
  const sel = $('#sf-group'), cur = sel.value;
  sel.innerHTML = '<option value="">(thư mục gốc)</option>' + e.detail.map((g) => `<option value="${esc(g)}">${esc(g)}/</option>`).join('');
  sel.value = cur;
  syncSiteForm();
});
$('#nginxTest').addEventListener('click', async () => showResult('nginx -t', await post('nginx-test')));

$('#aptUpdate').addEventListener('click', () => run('apt update', 'apt', { action: 'update' }));
$('#aptUpgrade').addEventListener('click', () => { if (confirm('Chạy apt upgrade? Các dịch vụ có thể bị khởi động lại.')) run('apt upgrade', 'apt', { action: 'upgrade' }); });
$('#aptCheck').addEventListener('click', async () => {
  const box = $('#upd');
  box.textContent = 'đang kiểm tra… (có thể mất vài giây)';
  try {
    const u = await get('updates');
    box.innerHTML = u.count === 0
      ? '<span class="tag ok">Mọi gói đã mới nhất</span> <span class="muted">(bấm "apt update" trước nếu chưa)</span>'
      : `<div><b>${u.count}</b> gói có bản mới</div><div class="scroll"><table style="margin-top:8px">
         ${u.items.slice(0, 60).map((x) => `<tr><td class="mono">${esc(x.name)}</td><td class="mono muted">${esc(x.old)}</td><td class="mono">→ ${esc(x.new)}</td></tr>`).join('')}
         </table></div>${u.count > 60 ? `<div class="muted">… và ${u.count - 60} gói khác</div>` : ''}`;
  } catch (e) { box.innerHTML = '<span class="err">Lỗi: ' + esc(e.message) + '</span>'; }
});

/* ---------- Log ---------- */
let logTimer = null;
async function loadLog() {
  const out = $('#lg-out');
  out.textContent = 'đang tải…';
  try {
    const j = await get('log', '&src=' + encodeURIComponent($('#lg-src').value) + '&n=' + $('#lg-n').value);
    out.textContent = j.ok ? (j.text || '(trống)') : 'Lỗi: ' + (j.error || '');
    out.scrollTop = out.scrollHeight;
  } catch (e) { out.textContent = 'Lỗi: ' + e.message; }
}
$('#lg-load').addEventListener('click', loadLog);
$('#lg-auto').addEventListener('change', (e) => {
  clearInterval(logTimer);
  if (e.target.checked) logTimer = setInterval(loadLog, 5000);
});

$('#reload').addEventListener('click', () => { refreshLive(); refreshStatic(); document.dispatchEvent(new Event('dp-reload')); });
$('#auto').addEventListener('change', schedule);

showTab((location.hash || '#overview').slice(1) || 'overview');
initSettings();
initNginx();
initProjects();
initProcs();
initDisk();
initLaravel();
initDb();
initDashboard();
initAlerts();
refreshLive().then(refreshStatic);
schedule();
setInterval(refreshStatic, 60000);
