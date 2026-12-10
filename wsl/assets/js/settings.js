/* Dev Portal: tab Cài đặt (giao diện, thu thập & lưu trữ, thông báo, ngưỡng cảnh báo, dữ liệu). */
import { $, esc, fmtBytes, get, post, toast } from './core.js';

const POLLS = [5, 10, 30, 60];
const THEMES = { auto: 'Theo hệ thống', light: 'Sáng', dark: 'Tối' };
let data = null;

/* ---------- giao diện sáng/tối (lưu trong trình duyệt) ---------- */
const mq = matchMedia('(prefers-color-scheme: dark)');
export const getTheme = () => (THEMES[localStorage.getItem('dp.theme')] ? localStorage.getItem('dp.theme') : 'auto');
export function applyTheme() {
  const t = getTheme();
  const dark = t === 'dark' || (t === 'auto' && mq.matches);
  document.documentElement.dataset.theme = t;
  document.documentElement.dataset.scheme = dark ? 'dark' : 'light';
  document.dispatchEvent(new Event('dp-theme'));
}
mq.addEventListener('change', () => { if (getTheme() === 'auto') applyTheme(); });

/* ---------- chu kỳ tự làm mới (giây, lưu trong trình duyệt) ---------- */
export const getPoll = () => { const p = Number(localStorage.getItem('dp.poll')); return POLLS.includes(p) ? p : 5; };

/* ---------- vẽ ---------- */
const thrKey = (r) => Object.keys(r).find((k) => !['on', 'sev', 'for', 'label'].includes(k));
const when = (ts) => (ts ? new Date(ts * 1000).toLocaleString('vi-VN') : '–');

function field(k) {
  const g = data.general[k];
  if (g.type === 'bool') {
    return `<label><input type="checkbox" data-g="${k}" ${g.value ? 'checked' : ''}> ${esc(g.label)}</label>`;
  }
  if (g.type === 'int') {
    return `<label class="fld"><span>${esc(g.label)}</span>
      <input type="number" data-g="${k}" value="${g.value}" min="${g.min}" max="${g.max}" step="1" required>
      <small class="muted">${g.min}–${g.max}, mặc định ${g.default}</small></label>`;
  }
  const ph = k === 'vhdx_path' && data.vhdx ? `tự tìm thấy: ${data.vhdx}` : '';
  return `<label class="fld wide"><span>${esc(g.label)}</span>
    <input type="text" data-g="${k}"${k.endsWith('_dir') || k.endsWith('_path') ? ' data-path' : ''} value="${esc(g.value)}" placeholder="${esc(ph)}" spellcheck="false"></label>`;
}

function render() {
  const box = $('#settings-body');
  if (!data) { box.innerHTML = '<div class="muted">đang tải…</div>'; return; }
  const sevOpts = (cur) => Object.entries(data.sev).map(([k, l]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const rows = Object.entries(data.alerts).map(([id, r]) => {
    const tk = thrKey(r);
    const d = data.defaults[id];
    return `<tr data-rule="${id}">
      <td><input type="checkbox" data-a="on" ${r.on ? 'checked' : ''} aria-label="Bật luật"></td>
      <td>${esc(r.label)}</td>
      <td><select data-a="sev">${sevOpts(r.sev)}</select></td>
      <td class="num">${tk ? `<input type="number" data-a="${tk}" value="${r[tk]}" min="0" max="100000" title="mặc định ${d[tk]}">` : '<span class="muted">–</span>'}</td>
      <td class="num"><input type="number" data-a="for" value="${r.for}" min="1" max="60" title="mặc định ${d.for}"></td></tr>`;
  }).join('');
  const st = data.store;
  const poll = getPoll();
  box.innerHTML = `
  <section class="card"><h2>Giao diện <span class="muted">(lưu trong trình duyệt này)</span></h2>
    <div class="fields">
      <label class="fld"><span>Màu</span><select id="st-theme">${Object.entries(THEMES).map(([k, l]) => `<option value="${k}"${k === getTheme() ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="fld"><span>Tự làm mới số liệu</span><select id="st-poll">${POLLS.map((p) => `<option value="${p}"${p === poll ? ' selected' : ''}>mỗi ${p} giây</option>`).join('')}</select></label>
    </div></section>

  <section class="card"><h2>Thông báo</h2>
    <div class="fields col">${field('toast')}${field('toast_resolved')}</div>
    <div class="actions" style="margin-top:10px"><button type="button" class="sm" data-toasttest>Gửi thử thông báo Windows</button></div>
    <div class="muted" style="margin-top:8px;font-size:12px">Thông báo trình duyệt: ${'Notification' in window ? { granted: 'đã bật', denied: 'bị chặn (đổi trong cài đặt trang của trình duyệt)', default: 'chưa bật (nút trên thẻ Cảnh báo)' }[Notification.permission] : 'trình duyệt không hỗ trợ'}.</div>
  </section>

  <section class="card wide"><h2>Thu thập và lưu trữ</h2>
    <div class="fields">${field('health_every')}${field('keep_raw_hours')}${field('keep_rollup_days')}${field('keep_alert_days')}</div>
    <div class="fields" style="margin-top:10px">${field('vhdx_path')}</div>
  </section>

  <section class="card wide"><h2>Ngưỡng cảnh báo</h2>
    <div class="scroll"><table class="rules">
      <tr><th>Bật</th><th>Luật</th><th>Mức</th><th class="num">Ngưỡng</th><th class="num">Sau (phút liên tiếp)</th></tr>${rows}
    </table></div>
    <div class="muted" style="margin-top:8px;font-size:12px">Cảnh báo mở khi điều kiện xấu đủ số phút liên tiếp, đóng khi tốt lại 2 phút liên tiếp. Rê chuột lên ô số để xem giá trị mặc định.</div>
  </section>

  <section class="card wide"><h2>Dữ liệu lịch sử</h2>
    <div class="kv">
      <div>File</div><div class="mono">${esc(st.path)}</div>
      <div>Dung lượng</div><div>${fmtBytes(st.bytes)}</div>
      <div>Mẫu từng phút / gộp 5 phút</div><div>${st.samples.toLocaleString('vi-VN')} / ${st.rollups.toLocaleString('vi-VN')} <span class="muted">(${st.metrics} số liệu)</span></div>
      <div>Dữ liệu cũ nhất</div><div>${when(st.oldest)}</div>
      <div>Cảnh báo đã lưu</div><div>${st.alerts}</div>
      <div>File cài đặt</div><div class="mono">${esc(data.file)}</div>
    </div>
    <div class="actions" style="margin-top:10px"><button type="button" id="st-compact">Dọn và nén (VACUUM)</button></div>
  </section>

  <div class="savebar"><span id="st-msg" class="muted"></span>
    <button type="button" class="danger" id="st-reset">Khôi phục mặc định</button>
    <button type="button" class="primary" id="st-save">Lưu cài đặt</button></div>`;
}

function collect() {
  const general = {};
  document.querySelectorAll('#settings-body [data-g]').forEach((el) => {
    general[el.dataset.g] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value.trim();
  });
  const alerts = {};
  document.querySelectorAll('#settings-body tr[data-rule]').forEach((tr) => {
    const r = {};
    tr.querySelectorAll('[data-a]').forEach((el) => {
      r[el.dataset.a] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value;
    });
    alerts[tr.dataset.rule] = r;
  });
  return { general, alerts };
}

async function load() {
  try { data = await get('settings'); } catch (e) { $('#settings-body').innerHTML = `<div class="err">Không tải được cài đặt: ${esc(e.message)}</div>`; return; }
  render();
}

const msg = (t, ok) => { const m = $('#st-msg'); if (m) { m.className = ok ? 'ok-text' : 'err'; m.textContent = t; } toast(t, ok ? 'ok' : 'bad'); };

export function initSettings() {
  applyTheme();
  document.querySelector('#nav a[data-tab="settings"]').addEventListener('click', load);
  if ((location.hash || '').slice(1) === 'settings') load();

  document.addEventListener('change', (e) => {
    if (e.target.id === 'st-theme') { localStorage.setItem('dp.theme', e.target.value); applyTheme(); }
    if (e.target.id === 'st-poll') { localStorage.setItem('dp.poll', e.target.value); document.dispatchEvent(new Event('dp-poll')); }
  });
  document.addEventListener('click', async (e) => {
    const id = e.target.id;
    if (id === 'st-save') {
      const bad = [...document.querySelectorAll('#settings-body input[type=number]')].find((el) => !el.checkValidity());
      if (bad) { bad.reportValidity(); return; }
      const r = await post('settings', collect());
      msg(r.ok ? '✓ ' + r.out : r.error, r.ok);
      if (r.ok) { const keep = r.out; await load(); msg('✓ ' + keep, true); }
    } else if (id === 'st-reset') {
      if (!confirm('Đưa mọi cài đặt (ngưỡng cảnh báo, lưu trữ, thông báo) về mặc định?')) return;
      const r = await post('settings-reset');
      await load(); msg(r.ok ? '✓ ' + r.out : r.error, r.ok);
    } else if (id === 'st-compact') {
      e.target.disabled = true; e.target.textContent = 'đang nén…';
      const r = await post('store-compact');
      await load(); msg(r.ok ? '✓ ' + r.out : r.error, r.ok);
    }
  });
}
