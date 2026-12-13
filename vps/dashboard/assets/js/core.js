/* VPS Portal: hàm dùng chung (chép từ wsl/assets/js/core.js, giữ đồng bộ khi sửa). */
import { icon } from './icons.js';
export const $ = (s) => document.querySelector(s);
export const $$ = (s) => [...document.querySelectorAll(s)];
export const TOKEN = document.querySelector('meta[name=token]').content;
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const fmtBytes = (b) => {
  if (b == null) return '–';
  const u = ['B','KB','MB','GB','TB']; let i = 0;
  while (b >= 1024 && i < 4) { b /= 1024; i++; }
  return (i > 1 ? b.toFixed(1) : Math.round(b)) + ' ' + u[i];
};
export const fmtDur = (s) => {
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d} ngày ${h} giờ` : h ? `${h} giờ ${m} phút` : `${m} phút`;
};
export const num = (n) => Number(n ?? 0).toLocaleString('vi-VN');
export const pct = (a, b) => (b ? Math.min(100, Math.round(a / b * 100)) : 0);
export const level = (p) => (p >= 90 ? 'bad' : p >= 75 ? 'warn' : '');

/* ---------- Nhãn trạng thái: luôn có biểu tượng SVG + chữ, không chỉ dựa vào màu ----------
 * ok (tròn + dấu tích) · warn (tam giác) · bad (tròn + dấu X) · off (hai vạch) · unk (dấu trừ) · none (vòng đứt nét)
 * acc (đang chạy / thông tin) và '' (trung tính) không có biểu tượng.
 * Ký hiệu chữ mà module cũ tự ghi ở đầu text được bỏ đi, biểu tượng chuẩn của mức đó thay vào. */
const LEVEL_ICON = { ok: 'check-circle', warn: 'triangle-alert', bad: 'x-circle', off: 'pause-circle', unk: 'minus-circle', none: 'dashed-circle' };
const LEVEL_WORD = { ok: 'ổn', warn: 'chú ý', bad: 'lỗi', off: 'đang tắt', unk: 'không rõ', none: 'chưa quản lý' };
export function tag(cls, text, title = '') {
  const lv = String(cls || '').split(' ')[0];
  let t = String(text ?? '');
  const name = LEVEL_ICON[lv];
  if (name) t = t.replace(/^\s*[✓✔▲●✕✘]\s*/, '');
  const ic = name ? icon(name) : '';
  return `<span class="tag ${esc(cls)}"${title ? ` title="${esc(title)}"` : ''}>${ic}${t ? `<span>${esc(t)}</span>` : `<span class="sr-only">${LEVEL_WORD[lv] || ''}</span>`}</span>`;
}
/* trạng thái systemd → tiếng Việt */
export const SVC_STATE = { running: 'đang chạy', exited: 'đã chạy xong', dead: 'đã dừng', inactive: 'đã dừng', failed: 'lỗi',
  activating: 'đang khởi động', deactivating: 'đang dừng', reloading: 'đang nạp lại', 'auto-restart': 'đang thử chạy lại', waiting: 'đang chờ' };
export const svcLabel = (s) => (s.active === 'active' ? SVC_STATE[s.sub] || s.sub : SVC_STATE[s.active] || s.active);
export const svcLevel = (s) => (s.active === 'active' ? 'ok' : s.active === 'failed' || (s.enabled === 'enabled' && s.active === 'inactive') ? 'bad' : '');
export const ago = (t) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - t));
  return s < 60 ? 'vừa xong' : s < 3600 ? `${Math.round(s / 60)} phút trước` : s < 86400 ? `${Math.round(s / 3600)} giờ trước`
    : s < 7 * 86400 ? `${Math.round(s / 86400)} ngày trước` : new Date(t * 1000).toLocaleDateString('vi-VN');
};


/* ---------- Toast: thông báo ngắn góc dưới phải ---------- */
export function toast(msg, type = 'ok', ms) {
  let box = document.getElementById('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
  }
  // hộp thoại modal nằm ở top layer: đặt toast bên trong để không bị che
  const host = document.querySelector('dialog[open]') || document.body;
  if (box.parentNode !== host) host.appendChild(box);
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  const ic = icon({ ok: 'check-circle', bad: 'x-circle', warn: 'triangle-alert', info: 'info-circle' }[type] || '');
  t.innerHTML = `<span class="ti" aria-hidden="true">${ic}</span><span class="tm"></span><button type="button" class="tx" aria-label="Đóng">×</button>`;
  // server thường đã ghi ✔/✘ ở đầu: bỏ để không lặp với biểu tượng của toast
  t.querySelector('.tm').textContent = String(msg ?? '').replace(/^\s*[✔✘✓✕]\s*/, '').slice(0, 600);
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 250); };
  t.querySelector('.tx').addEventListener('click', close);
  box.appendChild(t);
  while (box.children.length > 4) box.firstChild.remove();
  setTimeout(close, ms ?? (type === 'bad' ? 9000 : 4000));
  return t;
}
/** Toast theo kết quả API: { ok, out | error }. */
export function toastResult(r, okMsg) {
  const text = r.ok ? (okMsg || r.out || 'Xong') : (r.out || r.error || 'Thất bại');
  toast(r.ok ? text.split('\n')[0] : text, r.ok ? 'ok' : 'bad');
}

/* ---------- Hộp xác nhận (thay confirm() của trình duyệt) ----------
 * ask('Câu hỏi?\nGiải thích…')  hoặc  ask({ title, body, impact: [..], danger, ok, typed })
 * danger: nút xác nhận màu đỏ, con trỏ mặc định ở nút Hủy. typed: phải gõ đúng chuỗi này mới bấm được.
 * Trả Promise<boolean>. */
export function ask(o) {
  if (typeof o === 'string') { const [t, ...rest] = o.split('\n'); o = { title: t, body: rest.join('\n') }; }
  const { title, body = '', impact = [], danger = false, ok = 'Tiếp tục', cancel = 'Hủy', typed = null } = o;
  let d = document.getElementById('ask');
  if (!d) {
    d = document.createElement('dialog');
    d.id = 'ask';
    d.className = 'ask';
    d.dataset.nobusy = '';
    d.setAttribute('aria-labelledby', 'ask-t');
    d.setAttribute('aria-describedby', 'ask-b');
    document.body.appendChild(d);
  }
  const para = (s) => String(s).split('\n').filter((x) => x.trim()).map((x) => `<p>${esc(x)}</p>`).join('');
  d.classList.toggle('is-danger', danger);
  d.innerHTML = `<form method="dialog">
    <div class="ask-head">${danger ? `<span class="ask-ic" aria-hidden="true">${icon('triangle-alert')}</span>` : ''}<h2 id="ask-t">${esc(title)}</h2></div>
    <div id="ask-b" class="ask-body">${para(body)}
      ${impact.length ? `<div class="ask-impact"><div class="small muted">Ảnh hưởng</div><ul>${impact.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${typed ? `<label class="fld"><span>Gõ <b class="mono">${esc(typed)}</b> để xác nhận</span><input type="text" id="ask-typed" autocomplete="off" spellcheck="false"></label>` : ''}</div>
    <div class="actions ask-foot"><button value="cancel" formnovalidate>${esc(cancel)}</button>
      <button value="ok" class="${danger ? 'danger solid' : 'primary'}" id="ask-ok"${typed ? ' disabled' : ''}>${esc(ok)}</button></div></form>`;
  if (typed) d.querySelector('#ask-typed').addEventListener('input', (e) => { d.querySelector('#ask-ok').disabled = e.target.value.trim() !== typed; });
  return new Promise((resolve) => {
    d.returnValue = '';
    d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
    d.showModal();
    (typed ? d.querySelector('#ask-typed') : danger ? d.querySelector('button[value=cancel]') : d.querySelector('#ask-ok')).focus();
  });
}

/* ---------- Menu ⋯ (details.menu): đóng khi bấm ra ngoài / Esc / cuộn; menu trong bảng dùng vị trí cố định để không bị cắt ---------- */
document.addEventListener('click', (e) => {
  document.querySelectorAll('details.menu[open]').forEach((m) => {
    if (!m.contains(e.target) || e.target.closest('.menu-actions button')) m.open = false;
  });
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('details.menu[open]').forEach((m) => { m.open = false; m.querySelector('summary').focus(); }); });
document.addEventListener('toggle', (e) => {
  const m = e.target;
  if (!(m instanceof HTMLDetailsElement) || !m.classList.contains('rowmenu') || !m.open) return;
  const r = m.querySelector('summary').getBoundingClientRect(), pop = m.querySelector('.menu-pop');
  pop.style.position = 'fixed';
  pop.style.right = Math.max(8, innerWidth - r.right) + 'px';
  pop.style.top = r.bottom + 8 + 'px';
  const h = pop.offsetHeight;
  if (r.bottom + 8 + h > innerHeight - 8) pop.style.top = Math.max(8, r.top - 8 - h) + 'px';
}, true);
addEventListener('scroll', () => document.querySelectorAll('details.rowmenu[open]').forEach((m) => { m.open = false; }), true);

/* ---------- Nút đang chạy: nút vừa bấm bị khóa + hiện vòng xoay cho tới khi API trả lời ---------- */
let lastBtn = null, lastAt = 0;
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  // nút trong hộp xác nhận không tính: vòng xoay phải hiện ở nút đã mở hộp xác nhận
  if (b && !b.closest('[data-nobusy]')) { lastBtn = b; lastAt = performance.now(); }
}, true);
function claimButton() {
  // chỉ gắn với nút được bấm ngay trước đó (hộp thoại confirm có thể làm chậm vài giây)
  const b = lastBtn && performance.now() - lastAt < 30000 && document.contains(lastBtn) && !lastBtn.classList.contains('busy') ? lastBtn : null;
  lastBtn = null;
  if (b) { b.classList.add('busy'); b.setAttribute('aria-busy', 'true'); b.disabled = true; }
  return () => { if (b) { b.classList.remove('busy'); b.removeAttribute('aria-busy'); b.disabled = false; } };
}

/* ---------- Đường dẫn Windows → Linux (WSL) ----------
 * C:\Users\a\x  hoặc  C:/Users/a/x   → /mnt/c/Users/a/x
 * \\wsl.localhost\Ubuntu\home\a     → /home/a        (\\wsl$\Ubuntu\… cũng vậy)
 * bỏ dấu nháy bao quanh (Explorer "Copy as path") */
export function winToLinux(p) {
  let s = String(p ?? '').trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  let m = s.match(/^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i) || s.match(/^\/\/wsl(?:\.localhost|\$)\/[^/]+(\/.*)?$/i);
  if (m) return (m[1] || '/').replace(/\\/g, '/');
  m = s.match(/^([A-Za-z]):[\\/](.*)$/);
  if (m) return '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/').replace(/\/+$/, '');
  return s;
}
export const isWinPath = (p) => winToLinux(p) !== String(p ?? '').trim();
/* ô nhập có data-path: tự chuyển khi dán / rời ô, báo một toast */
function fixPathInput(el) {
  const v = el.value;
  if (!isWinPath(v)) return;
  el.value = winToLinux(v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  toast('Đã chuyển đường dẫn Windows thành ' + el.value, 'info');
}
document.addEventListener('paste', (e) => {
  const el = e.target.closest?.('input[data-path]');
  if (el) setTimeout(() => fixPathInput(el), 0);
});
document.addEventListener('focusout', (e) => { if (e.target.matches?.('input[data-path]')) fixPathInput(e.target); });

/* ---------- gọi API ---------- */
export async function get(part, qs = '') {
  const r = await fetch('?part=' + part + qs, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
export async function post(act, body = {}) {
  const release = claimButton();
  try {
    const r = await fetch('?act=' + act, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Portal-Token': TOKEN },
      body: JSON.stringify(body),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, error: 'Lỗi kết nối: ' + e.message };
  } finally {
    release();
  }
}
