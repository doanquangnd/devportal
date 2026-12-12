/* VPS Portal: trang Tổng quan — "Cần chú ý" (gom mọi thứ cần xử lý về một chỗ), app, việc gần đây.
 * Dữ liệu: status (app.js truyền vào) + apps / alerts / jobs / backups (tải ở đây). */
import { $, ago, esc, fmtBytes, get, pct, svcLabel, svcLevel, tag } from './core.js';
import { appCmd, appState, fetchApps } from './apps.js';
import { adoptRunning, JOB_STATE } from './manage.js';

let ctx = null;          // { cur(), status(), href(sub, app) }
let x = {};              // { apps, alerts, jobs, backups } của server đang xem
let loading = false;
let loadedFor = null;

const BACKUP_STALE = 36 * 3600;   // lịch chạy hằng ngày: quá 36 giờ chưa có bản mới là bất thường
const ORDER = { bad: 0, warn: 1 };

/** Danh sách việc cần chú ý, nặng trước. Mỗi mục: { lvl, title, hint, sub, app, job } */
function attention() {
  const d = ctx.status();
  const items = [];
  const add = (lvl, title, hint, go = {}) => items.push({ lvl, title, hint, ...go });

  for (const a of x.alerts?.active || []) add('bad', a.text, 'từ ' + ago(a.since), { sub: 'alerts' });

  for (const a of x.apps || []) {
    const [lvl, label] = appState(a);
    if (lvl === 'bad') add('bad', `App ${a.name} ${label}`, a.domain, { sub: 'app', app: a.name });
    if (a.active && !a.ssl) add('warn', `App ${a.name} chưa có SSL`, a.domain + ' đang chạy http', { sub: 'app', app: a.name });
    if (+a.restarts >= 3) add('warn', `App ${a.name} đã tự khởi động lại ${a.restarts} lần`, 'Có thể đang lỗi rồi chạy lại liên tục', { sub: 'app', app: a.name });
  }

  if (d) {
    for (const s of d.services) if (svcLevel(s) === 'bad') add('bad', `Dịch vụ ${s.unit.replace(/\.service$/, '')}: ${svcLabel(s)}`, s.desc, { sub: 'services' });
    const memP = pct(d.mem.used, d.mem.total);
    if (memP >= 90) add('bad', `RAM gần hết (${memP}%)`, 'còn ' + fmtBytes(d.mem.available), { sub: 'monitor' });
    const root = d.disks.find((k) => k.mount === '/') || d.disks[0];
    const diskP = root ? pct(root.used, root.total) : 0;
    if (diskP >= 85) add(diskP >= 95 ? 'bad' : 'warn', `Ổ đĩa / đã dùng ${diskP}%`, 'trống ' + fmtBytes(root.free), { sub: 'monitor' });
    const sec = d.security;
    if (sec.ssh_password) add('bad', 'SSH đang cho đăng nhập bằng mật khẩu', 'Nên tắt PasswordAuthentication khi đã dùng key', { sub: 'security' });
    if (sec.ufw && sec.ufw !== 'active') add('warn', 'Tường lửa ufw đang tắt', 'Chỉ nên mở 22 / 80 / 443', { sub: 'security' });
    if (!d.mem.swap_total) add('warn', 'Chưa có swap', 'Máy 2GB nên có swap 2GB', { sub: 'install' });
    if (sec.security_updates) add('warn', `${sec.security_updates} bản cập nhật bảo mật đang chờ`, `tổng ${sec.updates} gói`, { sub: 'install' });
    if (sec.reboot_required) add('warn', 'Cần khởi động lại máy', 'Sau khi cập nhật kernel / thư viện hệ thống', { sub: 'security' });
  }

  const now = Date.now() / 1000;
  /* job lỗi trong 24 giờ, bỏ qua nếu sau đó cùng việc đó (cùng tiêu đề, không tính phần trong ngoặc) đã chạy xong */
  const jobs = x.jobs?.jobs || [];
  const kind = (j) => j.title.replace(/\s*\(.*\)\s*$/, '');
  const failed = jobs.filter((j) => (j.state === 'failed' || j.state === 'lost') && now - j.start < 86400
    && !jobs.some((k) => k.state === 'done' && k.start > j.start && kind(k) === kind(j)));
  for (const j of failed.slice(0, 3)) add('warn', `Job lỗi: ${j.title}`, ago(j.start), { job: j });

  const b = x.backups;
  if (b?.ok) {
    const withDb = Object.entries(b.apps).filter(([, a]) => a.databases.length);
    if (withDb.length && b.schedule !== 'active') add('warn', 'Chưa bật lịch backup hằng ngày', withDb.map(([n]) => n).join(', ') + ' có database', { sub: 'backup' });
    for (const [n, a] of withDb) {
      const last = a.backups.filter((k) => !k.pre)[0];
      if (!last) add('warn', `App ${n} chưa có bản backup nào`, '', { sub: 'backup' });
      else if (b.schedule === 'active' && now - last.time > BACKUP_STALE) add('warn', `Backup của ${n} đã cũ`, 'bản mới nhất ' + ago(last.time), { sub: 'backup' });
      if (a.databases.some((k) => !k.exists)) add('warn', `Database của ${n} chưa được tạo`, '', { sub: 'backup' });
    }
  }
  return items.sort((p, q) => ORDER[p.lvl] - ORDER[q.lvl]);
}

function renderAttention() {
  const box = $('#c-attn');
  const st = ctx.status();
  const ready = st && x.apps && x.alerts && x.jobs && x.backups;
  const items = attention();
  const errs = ['apps', 'alerts', 'jobs', 'backups'].filter((k) => x[k + 'Err']);
  const head = `<div class="chart-head"><h2>Cần chú ý</h2>${items.length ? `<span class="muted">${items.length} việc</span>` : ''}</div>`;
  if (!items.length) {
    box.innerHTML = head + (ready
      ? `<div class="allgood">${tag('ok', 'Mọi thứ ổn')}<span class="muted">Không có cảnh báo, app ngừng chạy, job lỗi hay backup bị trễ.</span></div>`
      : '<div class="muted">đang kiểm tra…</div>');
  } else {
    box.innerHTML = head + `<ul class="attn">${items.map((it) => `<li class="attn-item ${it.lvl}">
        ${tag(it.lvl, it.lvl === 'bad' ? 'Lỗi' : 'Chú ý')}
        <div class="attn-body"><div class="attn-title">${esc(it.title)}</div>${it.hint ? `<div class="muted small">${esc(it.hint)}</div>` : ''}</div>
        ${it.job ? `<button type="button" class="sm" data-openjob="${esc(it.job.id)}" data-title="${esc(it.job.title)}">Xem log</button>`
          : `<a class="btn sm" href="${ctx.href(it.sub, it.app)}">${it.app ? 'Mở app' : 'Xem'}</a>`}</li>`).join('')}</ul>`;
  }
  if (errs.length) box.insertAdjacentHTML('beforeend', `<div class="muted small" style="margin-top:8px">Không tải được: ${errs.map(esc).join(', ')} (mục tương ứng có thể thiếu).</div>`);
}

function renderApps() {
  const box = $('#c-ov-apps');
  const list = x.apps;
  const head = `<div class="chart-head"><h2>App</h2><a class="btn sm" href="${ctx.href('apps')}">Tất cả app</a></div>`;
  if (!list) { box.innerHTML = head + `<div class="${x.appsErr ? 'err' : 'muted'}">${esc(x.appsErr || 'đang tải…')}</div>`; return; }
  if (!list.length) { box.innerHTML = head + '<div class="empty-state"><b>Chưa có app</b><div class="muted">Khai báo app đầu tiên để deploy từ git.</div><button type="button" class="primary" data-ov="new">Thêm app</button></div>'; return; }
  box.innerHTML = head + `<ul class="rows">${list.map((a) => {
    const [lvl, label] = appState(a);
    const rel = a.release ? `<span class="mono">${esc((a.release.sha || '').slice(0, 7))}</span> · ${esc(ago(a.release.time))}` : 'chưa có release';
    return `<li class="row">
      <div class="row-main"><a class="row-title" href="${ctx.href('app', a.name)}">${esc(a.name)}</a>
        <div class="muted small"><a href="${a.ssl ? 'https' : 'http'}://${esc(a.domain)}/" target="_blank" rel="noopener">${esc(a.domain)}</a> · ${rel}</div></div>
      ${tag(lvl, label)}
      <div class="actions nowrap"><button type="button" class="sm" data-ov="logs" data-app="${esc(a.name)}">Log</button>
        <button type="button" class="sm primary" data-ov="deploy" data-app="${esc(a.name)}">Deploy</button></div></li>`;
  }).join('')}</ul>`;
}

function renderJobs() {
  const box = $('#c-ov-jobs');
  const head = `<div class="chart-head"><h2>Việc gần đây</h2><a class="btn sm" href="${ctx.href('jobs')}">Tất cả</a></div>`;
  if (!x.jobs) { box.innerHTML = head + `<div class="${x.jobsErr ? 'err' : 'muted'}">${esc(x.jobsErr || 'đang tải…')}</div>`; return; }
  const list = x.jobs.jobs.slice(0, 6);
  box.innerHTML = head + (list.length ? `<ul class="rows">${list.map((j) => `<li class="row">
      <div class="row-main"><div class="row-title">${esc(j.title)}</div><div class="muted small">${esc(ago(j.start))}</div></div>
      ${JOB_STATE[j.state] || esc(j.state)}
      <button type="button" class="sm" data-openjob="${esc(j.id)}" data-title="${esc(j.title)}">Log</button></li>`).join('')}</ul>`
    : '<div class="muted">Chưa có job nào.</div>');
}

export function renderOverview() {
  if (!ctx?.cur()) return;
  renderAttention();
  renderApps();
  renderJobs();
}

/** Tải apps / alerts / jobs / backups song song; vẽ lại từng phần khi có. */
export async function loadOverview(force = false) {
  const id = ctx.cur();
  if (!id || (loading && !force)) return;
  if (loadedFor !== id) { x = {}; loadedFor = id; }
  loading = true;
  renderOverview();
  const q = '&id=' + encodeURIComponent(id);
  const one = async (k, fn) => {
    const r = await fn().catch((e) => ({ ok: false, error: e.message }));
    if (id !== ctx.cur() || r.stale) return;
    if (r.ok) { x[k] = k === 'apps' ? r.apps : r; delete x[k + 'Err']; } else x[k + 'Err'] = r.error || 'lỗi';
    renderOverview();
  };
  await Promise.all([
    one('apps', fetchApps),
    one('alerts', () => get('alerts', q)),
    one('jobs', () => get('jobs', q)),
    one('backups', () => get('backups', q)),
  ]);
  loading = false;
  if (id === ctx.cur()) adoptRunning(x.jobs?.jobs);
  document.dispatchEvent(new CustomEvent('vps:alerts', { detail: x.alerts?.active?.length || 0 }));
}

export function initOverview(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => { if (e.detail.sub === 'overview') loadOverview(); });
  document.addEventListener('vps:apps', (e) => { if (loadedFor === ctx.cur()) { x.apps = e.detail; renderOverview(); } });
  $('[data-pane=overview]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ov]');
    if (b) appCmd(b.dataset.ov, b.dataset.app);
  });
}
