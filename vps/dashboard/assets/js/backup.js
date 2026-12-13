/* VPS Portal: tab Backup — database theo app, lịch backup, bản backup trên VPS / ở máy, restore. */
import { $, ask, esc, fmtBytes, get, post, tag, toast, toastResult } from './core.js';
import { followJob } from './manage.js';

let ctx = null;
let data = null;
const synced = new Set();   // server đã tự đồng bộ trong lần mở trang này

const sid = () => encodeURIComponent(ctx.cur());
const changed = () => document.dispatchEvent(new CustomEvent('vps:backup-changed'));
const when = (t) => (t ? new Date(t * 1000).toLocaleString('vi-VN') : '–');
/* tên file <app>-YYYYmmdd-HHMMSS[-pre].tar → thời điểm (giờ VPS) */
const fileTime = (f) => { const m = f.match(/-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(-pre)?\.tar$/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : f; };

export async function loadBackup() {
  const box = $('#c-backup');
  const r = await get('backups', '&id=' + sid()).catch((e) => ({ ok: false, error: e.message }));
  data = r;
  if (!r.ok) { box.innerHTML = `<h2>Backup</h2><div class="err">${esc(r.error)}</div>`; return; }
  const next = r.next && r.next !== 'n/a' ? r.next : null;
  const apps = Object.entries(r.apps);
  box.innerHTML = `<div class="chart-head"><h2>Backup</h2><div class="actions">
      ${r.schedule === 'active'
        ? `${tag('ok', '✓ hằng ngày 03:30')} <button type="button" class="sm" data-b="sched-off">Tắt lịch</button>`
        : `${tag('warn', '▲ chưa có lịch')} <button type="button" class="sm primary" data-b="sched-on">Bật lịch hằng ngày 03:30</button>`}
      <button type="button" class="sm" data-b="sync">Kéo về máy</button></div></div>
    <div class="kv small">
      <div>Trên VPS</div><div class="mono">${esc(r.root)}/&lt;app&gt;/ · giữ 7 bản + 3 bản trước restore</div>
      <div>Ở máy này</div><div class="mono">${esc(r.local_dir)}/&lt;app&gt;/ · giữ 30 bản · kéo lần cuối ${esc(when(r.last_sync))}</div>
      ${next ? `<div>Lần chạy tới</div><div>${esc(next)}</div>` : ''}
    </div>
    ${apps.length ? apps.map(([name, a]) => appBlock(name, a, r.local[name] || {})).join('') : '<div class="muted">Chưa có app.</div>'}`;
}

export function appBlock(name, a, local) {
  const remote = new Map(a.backups.map((b) => [b.file, b]));
  const files = [...new Set([...remote.keys(), ...Object.keys(local)])].sort().reverse();
  const dbs = a.databases.length
    ? a.databases.map((d) => `${tag(d.exists ? 'ok' : 'warn', (d.exists ? '✓ ' : '▲ ') + d.engine + ': ' + d.name, d.exists ? 'đã có' : 'chưa tạo')}`).join(' ')
      + (a.databases.some((d) => !d.exists) ? ` <button type="button" class="sm" data-b="db-create" data-app="${esc(name)}">Tạo database</button>` : '')
    : '<span class="muted">chưa khai báo (thêm "databases" trong khai báo app)</span>';
  return `<h3 class="invh">${esc(name)}</h3>
    <div class="actions mb-8">Database: ${dbs}
      <button type="button" class="sm primary ml-auto" data-b="backup" data-app="${esc(name)}">Backup ngay</button></div>
    ${files.length ? `<div class="scroll"><table>
      <tr><th>Lúc (giờ VPS)</th><th>File</th><th class="num">Dung lượng</th><th>Trên VPS</th><th>Ở máy</th><th></th></tr>
      ${files.map((f) => {
        const rb = remote.get(f), lb = local[f];
        const shaOk = rb && lb && rb.sha256 && lb.sha256 === rb.sha256;
        return `<tr><td class="small">${esc(fileTime(f))}${f.endsWith('-pre.tar') ? ' ' + tag('', 'trước restore') : ''}</td>
          <td class="mono small">${esc(f)}</td><td class="num">${fmtBytes((rb || lb).size)}</td>
          <td>${rb ? tag('ok', '✓') : '<span class="muted">–</span>'}</td>
          <td>${lb ? tag(shaOk || !rb ? 'ok' : 'warn', shaOk || !rb ? '✓' : '▲ khác SHA256') : '<span class="muted">–</span>'}</td>
          <td><div class="actions nowrap">${rb ? `<button type="button" class="sm" data-b="restore" data-app="${esc(name)}" data-file="${esc(f)}">Restore</button>`
            : `<button type="button" class="sm" data-b="push" data-app="${esc(name)}" data-file="${esc(f)}">Đưa lên VPS</button>`}</div></td></tr>`;
      }).join('')}</table></div>` : '<div class="muted">Chưa có bản backup.</div>'}`;
}

/* srv chụp lúc bấm nút (CORE-08): hộp thoại đóng muộn thì job vẫn chạy trên đúng server, dù đã đổi server đang chọn. */
function restoreDialog(app, file, srv) {
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform">
    <div class="head"><b>Restore ${esc(app)}</b></div>
    <div>Từ <span class="mono">${esc(file)}</span> (${esc(fileTime(file))})</div>
    <label class="fld"><span>Khôi phục</span><select id="rs-what">
      <option value="all">Database + file shared (.env, dữ liệu)</option><option value="db">Chỉ database</option><option value="shared">Chỉ file shared</option></select></label>
    <div class="banner">Dữ liệu hiện tại sẽ bị <b>ghi đè</b> (database được xóa rồi nạp lại đúng như lúc backup). Trước khi ghi đè, VPS tự tạo một bản "trước restore" để quay lại được.
      Tiến trình app tạm dừng trong lúc restore (API trả 502 vài giây đến vài phút tùy dung lượng).</div>
    <label><input type="checkbox" id="rs-ok" class="w-auto"> Tôi hiểu, ghi đè dữ liệu của ${esc(app)}</label>
    <div class="actions justify-end"><button value="cancel" formnovalidate>Hủy</button><button value="ok" class="danger" id="rs-go" disabled>Restore</button></div>
  </form>`;
  d.showModal();
  $('#rs-ok').onchange = (e) => { $('#rs-go').disabled = !e.target.checked; };
  d.addEventListener('close', () => {
    if (d.returnValue === 'ok') startJob('app-restore', [app, file, $('#rs-what').value], '', srv);
  }, { once: true });
}

/** srv mặc định lấy ngay lúc gọi (trước await ask) để job không chạy nhầm server khi đổi server giữa chừng. */
async function startJob(kind, params, confirmMsg = '', srv = ctx.cur()) {
  if (confirmMsg && !(await ask(confirmMsg))) return;
  const r = await post('job', { id: srv, kind, params });
  if (!r.ok) { toastResult(r); return; }
  followJob(r.job, r.title, true, srv);
}

/** Kéo bản backup còn thiếu về máy. quiet: chạy nền khi mở dashboard, chỉ báo khi có bản mới / lỗi. */
export async function syncBackups(quiet = false) {
  const id = ctx.cur();
  if (!id) return;
  if (quiet) { if (synced.has(id)) return; synced.add(id); }
  const r = await post('backup-sync', { id });
  if (!quiet || !r.ok || r.got?.length) toastResult(r);
  changed();
}

export function initBackup(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => { if (e.detail.sub === 'backup') loadBackup(); });
  document.addEventListener('vps:backup-changed', () => { if (!$('#tab-server [data-pane=backup]').hidden) loadBackup(); });
  document.addEventListener('vps:job-done', changed);
  $('#c-backup').addEventListener('click', onBackupClick);
}

/** Nút trong khối backup (trang Backup và tab Backup của trang app). */
export async function onBackupClick(e) {
    const b = e.target.closest('[data-b]');
    if (!b) return;
    const app = b.dataset.app;
    const srv = ctx.cur();   // chụp trước mọi await (CORE-08)
    switch (b.dataset.b) {
      case 'sync': syncBackups(false); break;
      case 'backup': startJob('app-backup', [app]); break;
      case 'restore': restoreDialog(app, b.dataset.file, srv); break;
      case 'db-create': startJob('app-db-create', [app], `Tạo database cho ${app}?\nUser riêng + mật khẩu ngẫu nhiên, ghi vào /srv/apps/${app}/shared/.vpsportal-db.env. Database đã có thì giữ nguyên.`); break;
      case 'sched-on': startJob('backup-schedule', ['on'], 'Bật backup hằng ngày lúc 03:30 (giờ VPS) cho mọi app?\nGiữ 7 bản trên VPS; dashboard tự kéo bản mới về máy khi mở.'); break;
      case 'sched-off': startJob('backup-schedule', ['off'], { title: 'Tắt lịch backup hằng ngày?', danger: true, ok: 'Tắt lịch', body: 'Bản backup đang có vẫn giữ. Chỉ còn backup khi bấm "Backup ngay".' }); break;
      case 'push': {
        if (!(await ask({ title: 'Đưa bản backup lên VPS?', ok: 'Đưa lên', body: `${b.dataset.file}\nChép từ máy này lên VPS (kiểm tra SHA256) để restore được. Chưa ghi đè gì.` }))) return;
        const r = await post('backup-push', { id: srv, app, file: b.dataset.file });
        toastResult(r);
        changed();
        break;
      }
      default:
    }
}
