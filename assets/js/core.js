/* Dev Portal: hàm dùng chung (DOM, định dạng, gọi API). */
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


/* ---------- gọi API ---------- */
export async function get(part, qs = '') {
  const r = await fetch('?part=' + part + qs, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
export async function post(act, body = {}) {
  try {
    const r = await fetch('?act=' + act, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Portal-Token': TOKEN },
      body: JSON.stringify(body),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, error: 'Lỗi kết nối: ' + e.message };
  }
}
