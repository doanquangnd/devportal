/* VPS Portal: hàm dùng chung (chép từ wsl/assets/js/core.js, giữ đồng bộ khi sửa). */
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
  const icon = { ok: '✓', bad: '✕', warn: '▲', info: 'ℹ' }[type] || '';
  t.innerHTML = `<span class="ti">${icon}</span><span class="tm"></span><button type="button" class="tx" aria-label="Đóng">×</button>`;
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

/* ---------- Nút đang chạy: nút vừa bấm bị khóa + hiện vòng xoay cho tới khi API trả lời ---------- */
let lastBtn = null, lastAt = 0;
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) { lastBtn = b; lastAt = performance.now(); }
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
