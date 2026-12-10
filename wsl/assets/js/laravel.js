/* Dev Portal: tab Laravel — lệnh artisan hay dùng, sửa .env, xem log Laravel lọc theo mức. */
import { $, esc, fmtBytes, get, post, toast, toastResult } from './core.js';

let apps = [], cmds = {}, cur = null;
let env = null, envDirty = false;
let logq = { file: '', level: '', q: '' }, logData = null, open = new Set();

const GROUPS = [
  ['Migration', ['migrate:status', 'migrate', 'migrate:rollback', 'db:seed', 'migrate:fresh']],
  ['Cache', ['optimize:clear', 'optimize', 'config:clear', 'cache:clear', 'route:clear', 'view:clear']],
  ['Queue', ['queue:restart', 'queue:failed', 'queue:retry', 'queue:flush']],
  ['Khác', ['about', 'route:list', 'schedule:list', 'storage:link', 'key:generate']],
];
const LV = { emergency: 'bad', alert: 'bad', critical: 'bad', error: 'bad', warning: 'warn', notice: 'acc', info: 'acc', debug: '' };
const job = (id, title) => document.dispatchEvent(new CustomEvent('dp-job', { detail: { id, title } }));
const result = (title, r) => document.dispatchEvent(new CustomEvent('dp-result', { detail: { title, r } }));

function renderHead() {
  const box = $('#c-lv-head');
  if (!apps.length) { box.innerHTML = '<h2>Laravel</h2><div class="muted">Không tìm thấy ứng dụng Laravel (thư mục có file artisan) trong thư mục dự án.</div>'; return; }
  box.innerHTML = `<div class="chart-head"><h2>Ứng dụng Laravel</h2>
      <select id="lv-app">${apps.map((a) => `<option value="${esc(a.id)}"${cur && a.id === cur.id ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>
    ${cur ? `<div class="kv">
      <div>Thư mục</div><div><span class="mono">${esc(cur.path)}</span> <span class="openlinks"><button type="button" class="sm linkbtn" data-terminal="${esc(cur.path)}" title="Mở Windows Terminal (WSL) tại thư mục này">Terminal</button><button type="button" class="sm linkbtn" data-explorer="${esc(cur.path)}" title="Mở trong File Explorer của Windows">Explorer</button></span></div>
      <div>Domain</div><div>${cur.domains.map((d) => `<a href="https://${esc(d)}" target="_blank" rel="noopener">${esc(d)}</a>`).join(' ') || '<span class="muted">chưa có</span>'}</div>
      <div>PHP</div><div>${esc(cur.php ? 'PHP ' + cur.php + ' (theo site)' : 'PHP mặc định')}</div></div>` : ''}`;
}

function renderArtisan() {
  $('#c-lv-artisan').innerHTML = `<h2>Artisan</h2>
    ${GROUPS.map(([g, list]) => `<div class="artgroup"><span class="muted small">${g}</span>
      ${list.filter((c) => cmds[c]).map((c) => `<button type="button" class="sm${cmds[c].confirm === 'danger' ? ' danger' : ''}" data-artisan="${esc(c)}" title="${esc(cmds[c].label)}">${esc(cmds[c].args)}</button>`).join('')}</div>`).join('')}
    <div class="muted small" style="margin-top:8px">Chạy với --no-interaction: ứng dụng ở APP_ENV=production sẽ tự từ chối migrate thay vì hỏi.</div>`;
}

function renderEnv() {
  const box = $('#c-lv-env');
  if (!env) { box.innerHTML = '<h2>.env</h2><div class="muted">đang tải…</div>'; return; }
  if (!env.ok) { box.innerHTML = `<h2>.env</h2><div class="err">${esc(env.error)}</div>`; return; }
  if (!env.exists) {
    box.innerHTML = `<h2>.env</h2><div class="muted">Chưa có file .env.</div>
      ${env.example ? '<button type="button" class="sm primary" id="env-example">Tạo từ .env.example</button>' : ''}`;
    return;
  }
  box.innerHTML = `<div class="chart-head"><h2>.env ${envDirty ? '<span class="tag warn">chưa lưu</span>' : ''}</h2>
      <div class="actions"><button type="button" class="sm" id="env-reload">Tải lại</button>
        <button type="button" class="sm primary" id="env-save">Lưu (Ctrl+S)</button></div></div>
    <textarea id="env-text" class="envedit" spellcheck="false" autocomplete="off">${esc(env.content)}</textarea>
    <div class="muted small" id="env-msg">${env.backup ? 'Bản trước lần lưu gần nhất: .env.devportal.bak' : ''}</div>`;
}

function renderLog() {
  const box = $('#c-lv-log');
  const d = logData;
  if (!d) { box.innerHTML = '<h2>Log Laravel</h2><div class="muted">đang tải…</div>'; return; }
  if (!d.files.length) { box.innerHTML = '<h2>Log Laravel</h2><div class="muted">storage/logs chưa có file .log</div>'; return; }
  const total = Object.values(d.counts).reduce((a, b) => a + b, 0);
  box.innerHTML = `<div class="chart-head"><h2>Log Laravel</h2>
      <div class="actions">
        <select id="lg-file">${d.files.map((f) => `<option value="${esc(f.name)}"${f.name === d.file ? ' selected' : ''}>${esc(f.name)} (${fmtBytes(f.size)})</option>`).join('')}</select>
        <input type="search" id="lg-q" placeholder="tìm trong thông điệp…" value="${esc(logq.q)}">
        <button type="button" class="sm" id="lg-reload">Tải lại</button></div></div>
    <div class="segs" role="group" aria-label="Mức log">
      <button type="button" class="seg${logq.level === '' ? ' on' : ''}" data-lvl="">tất cả · ${total}</button>
      ${Object.keys(LV).filter((l) => d.counts[l]).map((l) => `<button type="button" class="seg${logq.level === l ? ' on' : ''}" data-lvl="${l}">${l} · ${d.counts[l]}</button>`).join('')}
    </div>
    ${d.truncated ? '<div class="muted small">File lớn: chỉ đọc 3MB cuối.</div>' : ''}
    <div class="lvlog">${d.items.map((it, i) => `<div class="lvitem${open.has(i) ? ' open' : ''}" data-i="${i}">
        <div class="lvline"><span class="tag ${LV[it.level] || ''}">${esc(it.level)}</span><span class="mono muted small">${esc(it.time)}</span>
          <span class="lvmsg">${esc(it.msg)}</span>${it.detail ? '<span class="muted small">▸ chi tiết</span>' : ''}</div>
        ${open.has(i) && it.detail ? `<pre class="log">${esc(it.detail)}</pre>` : ''}</div>`).join('') || '<div class="muted">không có mục nào khớp</div>'}</div>
    ${d.matched > d.items.length ? `<div class="muted small">Hiện ${d.items.length}/${d.matched} mục mới nhất.</div>` : ''}`;
}

async function loadEnv() {
  env = null; envDirty = false; renderEnv();
  env = await get('laravel-env', '&id=' + encodeURIComponent(cur.id)).catch((e) => ({ ok: false, error: e.message }));
  renderEnv();
}
async function loadLog() {
  const qs = `&id=${encodeURIComponent(cur.id)}&file=${encodeURIComponent(logq.file)}&level=${logq.level}&q=${encodeURIComponent(logq.q)}`;
  logData = await get('laravel-log', qs).catch(() => null);
  open = new Set();
  renderLog();
}
function selectApp(id) {
  cur = apps.find((a) => a.id === id) || apps[0] || null;
  localStorage.setItem('dp.lvapp', cur?.id || '');
  logq = { file: '', level: '', q: '' };
  renderHead(); renderArtisan();
  if (cur) { loadEnv(); loadLog(); }
}

export async function loadLaravel() {
  try {
    const d = await get('laravel');
    apps = d.apps; cmds = d.cmds;
  } catch (e) { $('#c-lv-head').innerHTML = `<h2>Laravel</h2><div class="err">${esc(e.message)}</div>`; return; }
  selectApp(cur?.id || localStorage.getItem('dp.lvapp') || '');
}

async function saveEnv() {
  const r = await post('env-save', { id: cur.id, content: $('#env-text').value, mtime: env.mtime });
  if (r.ok) {
    env.content = $('#env-text').value; env.mtime = r.mtime; env.backup = true; envDirty = false;
    renderEnv();
    $('#env-msg').textContent = r.out;
    toast(r.out, r.out.includes('config:clear') ? 'warn' : 'ok', 7000);
  } else toastResult(r);
}

export function initLaravel() {
  document.querySelector('#nav a[data-tab="laravel"]').addEventListener('click', () => { if (!apps.length) loadLaravel(); });
  if ((location.hash || '').slice(1) === 'laravel') loadLaravel();
  const tab = $('#tab-laravel');
  tab.addEventListener('change', (e) => {
    if (e.target.id === 'lv-app') {
      if (envDirty && !confirm('.env chưa lưu. Bỏ thay đổi?')) { e.target.value = cur.id; return; }
      selectApp(e.target.value);
    }
    if (e.target.id === 'lg-file') { logq.file = e.target.value; loadLog(); }
  });
  let qTimer = null;
  tab.addEventListener('input', (e) => {
    if (e.target.id === 'env-text' && !envDirty) {
      envDirty = true;
      $('#c-lv-env h2').insertAdjacentHTML('beforeend', ' <span class="tag warn">chưa lưu</span>');
    }
    if (e.target.id === 'lg-q') {
      clearTimeout(qTimer);
      qTimer = setTimeout(async () => {
        logq.q = e.target.value;
        await loadLog();
        const q = $('#lg-q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
      }, 350);
    }
  });
  tab.addEventListener('keydown', (e) => {
    if (e.target.id === 'env-text' && (e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveEnv(); }
  });
  tab.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    const item = e.target.closest('.lvitem');
    if (!b && item) {
      const i = +item.dataset.i;
      open.has(i) ? open.delete(i) : open.add(i);
      renderLog();
      return;
    }
    if (!b) return;
    if (b.dataset.artisan) {
      const c = b.dataset.artisan, m = cmds[c];
      if (m.confirm && !confirm(`${m.confirm === 'danger' ? '⚠ ' : ''}php artisan ${m.args}\n${m.label}\nỨng dụng: ${cur.name}`)) return;
      const r = await post('artisan', { id: cur.id, cmd: c });
      r.job ? job(r.job, `php artisan ${m.args} · ${cur.name}`) : result('artisan', r);
    } else if (b.id === 'env-save') saveEnv();
    else if (b.id === 'env-reload') { if (!envDirty || confirm('Bỏ thay đổi chưa lưu?')) loadEnv(); }
    else if (b.id === 'env-example') { const r = await post('env-example', { id: cur.id }); toastResult(r); loadEnv(); }
    else if (b.id === 'lg-reload') loadLog();
    else if ('lvl' in b.dataset) { logq.level = b.dataset.lvl; loadLog(); }
  });
  window.addEventListener('beforeunload', (e) => { if (envDirty) { e.preventDefault(); e.returnValue = ''; } });
}
