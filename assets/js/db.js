/* Dev Portal: tab Database (phần thêm) — khôi phục từ file sao lưu, tự sao lưu theo lịch, slow query log. */
import { $, esc, fmtBytes, get, post } from './core.js';

let d = null;
const job = (id, title) => document.dispatchEvent(new CustomEvent('dp-job', { detail: { id, title } }));
const result = (title, r) => document.dispatchEvent(new CustomEvent('dp-result', { detail: { title, r } }));
const when = (t) => new Date(t * 1000).toLocaleString('vi-VN');

function renderBackups() {
  const a = d.auto;
  $('#c-db-backups').innerHTML = `<div class="chart-head"><h2>Sao lưu &amp; khôi phục</h2>
      <div class="actions"><button type="button" class="sm" id="db-auto-now" ${a.dbs ? '' : 'disabled'}>Sao lưu ngay (theo cài đặt)</button></div></div>
    <div class="muted small">Tự sao lưu: ${a.dbs ? `<b>${esc(a.dbs === '*' ? 'mọi database' : a.dbs)}</b> lúc ${a.hour}:00 mỗi ngày, giữ ${a.keep} bản/database → <span class="mono">${esc(d.dir)}/auto</span>${a.last ? ` · lần gần nhất ${esc(a.last)}` : ''}` : 'đang tắt'}
      · <a href="#settings" data-goto="settings">đổi trong Cài đặt</a></div>
    ${d.backups.length ? `<div class="scroll"><table style="margin-top:8px">
      <tr><th>File</th><th class="num">Dung lượng</th><th>Lúc</th><th></th></tr>
      ${d.backups.map((b) => `<tr><td class="mono">${esc(b.file)}${b.auto ? ' <span class="tag">tự động</span>' : ''}</td>
        <td class="num">${fmtBytes(b.size)}</td><td class="muted">${when(b.mtime)}</td>
        <td class="nowrap"><button type="button" class="sm" data-restore="${esc(b.file)}" data-db="${esc(b.db || '')}">Khôi phục…</button>
          <button type="button" class="sm danger" data-bdel="${esc(b.file)}">Xóa</button></td></tr>`).join('')}
      </table></div>` : `<div class="muted" style="margin-top:8px">Chưa có file nào trong <span class="mono">${esc(d.dir)}</span>. Bấm "Sao lưu" ở bảng database, hoặc chép file .sql / .sql.gz vào đó để khôi phục.</div>`}`;
}

function renderSlow() {
  const s = d.slow;
  const box = $('#c-db-slow');
  if (!s.ok) { box.innerHTML = `<h2>Slow query log</h2><div class="err">${esc(s.error)}</div>`; return; }
  box.innerHTML = `<div class="chart-head"><h2>Slow query log ${s.on ? '<span class="tag ok">đang bật</span>' : '<span class="tag">tắt</span>'}</h2>
      <div class="actions">
        <label>ngưỡng <input type="number" id="slow-long" min="0" max="60" step="0.1" value="${s.long}" style="width:80px"> giây</label>
        <label><input type="checkbox" id="slow-noindex" ${s.noindex ? 'checked' : ''}> cả truy vấn không dùng index</label>
        <button type="button" class="sm primary" data-slow="on">${s.on ? 'Áp dụng' : 'Bật'}</button>
        ${s.on ? '<button type="button" class="sm" data-slow="off">Tắt</button>' : ''}
        ${s.rows.length ? '<button type="button" class="sm danger" id="slow-clear">Xóa log</button>' : ''}
        <button type="button" class="sm" id="slow-reload">Tải lại</button></div></div>
    <div class="muted small">Ghi vào bảng mysql.slow_log (log_output=TABLE). Bật bằng SET GLOBAL: MySQL khởi động lại thì tự tắt.</div>
    ${s.rows.length ? `<div class="scroll"><table style="margin-top:8px">
      <tr><th>Lúc</th><th class="num">Giây</th><th class="num">Trả về / quét</th><th>DB</th><th>Truy vấn</th></tr>
      ${s.rows.map((r) => `<tr><td class="muted nowrap">${esc(r.start_time)}</td><td class="num"><b>${(+r.secs).toFixed(3)}</b></td>
        <td class="num">${r.rows_sent} / ${r.rows_examined}</td><td class="mono">${esc(r.db)}</td>
        <td class="mono small"><div class="sqltext" title="${esc(r.sql_text)}">${esc(r.sql_text)}</div></td></tr>`).join('')}
      </table></div>` : `<div class="muted" style="margin-top:8px">${s.on ? 'Chưa có truy vấn chậm nào.' : ''}</div>`}`;
}

export async function loadDb() {
  try { d = await get('db-extra'); } catch (e) { $('#c-db-backups').innerHTML = `<h2>Sao lưu</h2><div class="err">${esc(e.message)}</div>`; return; }
  renderBackups(); renderSlow();
}

export function initDb() {
  document.querySelector('#nav a[data-tab="db"]').addEventListener('click', loadDb);
  if ((location.hash || '').slice(1) === 'db') loadDb();
  document.addEventListener('dp-con-closed', () => { if (!$('#tab-db').hidden) loadDb(); });
  $('#tab-db').addEventListener('click', async (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) { e.preventDefault(); document.querySelector(`#nav a[data-tab="${g.dataset.goto}"]`).click(); return; }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.restore) {
      const db = prompt(`Khôi phục ${b.dataset.restore} vào database nào?\n(chưa có thì tự tạo; đã có thì các bảng trong file sẽ GHI ĐÈ bảng cùng tên)`, b.dataset.db);
      if (!db) return;
      const r = await post('db-restore', { file: b.dataset.restore, db: db.trim() });
      r.job ? job(r.job, 'Khôi phục ' + db) : result('Khôi phục', r);
    } else if (b.dataset.bdel) {
      if (!confirm('Xóa file sao lưu ' + b.dataset.bdel + '?')) return;
      const r = await post('backup-delete', { file: b.dataset.bdel });
      if (!r.ok) result('Xóa', r);
      loadDb();
    } else if (b.id === 'db-auto-now') {
      const r = await post('db-backup-auto');
      r.job ? job(r.job, 'Sao lưu database') : result('Sao lưu', r);
    } else if (b.dataset.slow) {
      const r = await post('slow-set', { on: b.dataset.slow === 'on', long: +$('#slow-long').value, noindex: $('#slow-noindex').checked });
      if (!r.ok) result('Slow query log', r);
      loadDb();
    } else if (b.id === 'slow-clear') {
      if (!confirm('Xóa toàn bộ bảng mysql.slow_log?')) return;
      const r = await post('slow-clear');
      if (!r.ok) result('Slow query log', r);
      loadDb();
    } else if (b.id === 'slow-reload') loadDb();
  });
}
