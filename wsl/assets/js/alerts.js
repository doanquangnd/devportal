/* Dev Portal: cảnh báo (thanh trên cùng, thẻ trên Tổng quan, lịch sử, thông báo trình duyệt / Windows). */
import { $, esc, fmtDur, get, post, toast, toastResult } from './core.js';

const SEV = { crit: ['bad', '●', 'Nghiêm trọng'], warn: ['warn', '▲', 'Cảnh báo'], info: ['acc', 'ℹ', 'Thông tin'] };
const sevTag = (s) => { const [c, i, l] = SEV[s] || SEV.info; return `<span class="tag ${c}">${i} ${l}</span>`; };
const when = (ts) => new Date(ts * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });

let open = [];
let info = null;   // ?part=alerts: lịch sử, luật, toast
let timer = null;
const seen = new Set(JSON.parse(sessionStorage.getItem('dp.alerts.seen') || '[]'));

/* ---------- thanh cảnh báo dưới thanh tab (mọi tab đều thấy) ---------- */
function renderBar() {
  const bar = $('#alertbar');
  const act = open.filter((a) => !a.acked);
  bar.hidden = act.length === 0;
  if (!act.length) return;
  const worst = act.some((a) => a.sev === 'crit') ? 'crit' : act.some((a) => a.sev === 'warn') ? 'warn' : 'info';
  bar.className = 'alertbar ' + worst;
  bar.innerHTML = `${sevTag(worst)} <b>${act.length} cảnh báo</b> <span>${esc(act[0].title)}${act.length > 1 ? ` và ${act.length - 1} cảnh báo khác` : ''}</span>
    <a href="#overview" data-goalerts>Xem</a>`;
}

/* ---------- thẻ Cảnh báo trên Tổng quan ---------- */
function renderCard() {
  const box = $('#c-alerts');
  const now = Date.now() / 1000;
  const rows = open.map((a) => `<tr class="${a.acked ? 'acked' : ''}">
      <td>${sevTag(a.sev)}</td>
      <td><b>${esc(a.title)}</b>${a.detail ? `<div class="muted">${esc(a.detail)}</div>` : ''}</td>
      <td class="muted">từ ${when(a.opened)}<div>${fmtDur(now - a.opened)}</div></td>
      <td>${a.acked ? '<span class="muted">đã biết</span>' : `<button class="sm" data-ack="${a.id}">Đã biết</button>`}</td></tr>`).join('');
  const hist = (info?.history || []).slice(0, 50).map((a) => `<tr>
      <td>${sevTag(a.sev)}</td><td>${esc(a.title)}</td>
      <td class="muted">${when(a.opened)} → ${when(a.closed)}</td><td class="num">${fmtDur(a.closed - a.opened)}</td></tr>`).join('');
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  box.innerHTML = `<div class="chart-head"><h2>Cảnh báo</h2><div class="actions">
      ${perm === 'default' ? '<button class="sm" data-notify>Bật thông báo trình duyệt</button>' : ''}
      ${info ? `<label class="sm-label"><input type="checkbox" data-toast ${info.toast ? 'checked' : ''}> thông báo Windows</label>
               <button class="sm" data-toasttest>Gửi thử</button>` : ''}
    </div></div>
    ${open.length ? `<div class="scroll"><table>${rows}</table></div>` : '<div class="okline">✓ Không có cảnh báo nào đang mở.</div>'}
    <details class="hist"${hist ? '' : ' hidden'}><summary>Lịch sử (${info?.history?.length || 0} cảnh báo đã đóng, giữ 30 ngày)</summary>
      <div class="scroll"><table><tr><th>Mức</th><th>Cảnh báo</th><th>Thời gian</th><th class="num">Kéo dài</th></tr>${hist}</table></div></details>`;
}

/* ---------- thông báo trình duyệt cho cảnh báo mới (khi portal đang mở) ---------- */
function notifyNew() {
  const fresh = open.filter((a) => !seen.has(a.id));
  fresh.forEach((a) => seen.add(a.id));
  sessionStorage.setItem('dp.alerts.seen', JSON.stringify([...seen].slice(-200)));
  if (!fresh.length || !('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
  const a = fresh[0];
  new Notification('Dev Portal: ' + (SEV[a.sev]?.[2] || ''), { body: fresh.length > 1 ? `${a.title} (+${fresh.length - 1})` : a.title, tag: 'devportal-' + a.id });
}

async function loadInfo() {
  try { info = await get('alerts'); open = info.open; } catch (e) { /* giữ dữ liệu cũ */ }
  renderBar(); renderCard();
}

/* ---------- API cho app.js ---------- */
let first = true;
export function renderAlerts(list) {
  const changed = JSON.stringify(list.map((a) => [a.id, a.acked])) !== JSON.stringify(open.map((a) => [a.id, a.acked]));
  const closedSome = open.some((a) => !list.find((b) => b.id === a.id));
  open = list;
  if (first) { list.forEach((a) => seen.add(a.id)); first = false; } // không báo lại cảnh báo cũ khi vừa mở trang
  notifyNew();
  renderBar();
  if (closedSome) loadInfo(); else if (changed) renderCard();
}

export function initAlerts() {
  // thanh cảnh báo dính ngay dưới header (header cao thấp tùy độ rộng màn hình)
  const hdr = document.querySelector('header');
  new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', hdr.offsetHeight + 'px')).observe(hdr);
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-ack],[data-notify],[data-toasttest],[data-goalerts]');
    if (!t) return;
    if (t.dataset.goalerts !== undefined) {
      e.preventDefault();
      document.querySelector('#nav a[data-tab="overview"]').click();
      $('#c-alerts').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (t.dataset.ack) {
      const r = await post('alert-ack', { id: Number(t.dataset.ack) });
      if (!r.ok) toastResult(r); else { toast('Đã đánh dấu đã xem'); loadInfo(); }
    } else if (t.dataset.notify !== undefined) {
      await Notification.requestPermission(); renderCard();
    } else if (t.dataset.toasttest !== undefined) {
      const r = await post('toast-test');
      toastResult(r);
    }
  });
  document.addEventListener('change', async (e) => {
    const t = e.target.closest('[data-toast]');
    if (!t) return;
    const r = await post('toast', { on: t.checked });
    if (!r.ok) { toastResult(r); t.checked = !t.checked; } else { toast(r.toast ? 'Đã bật thông báo Windows' : 'Đã tắt thông báo Windows'); if (info) info.toast = r.toast; }
  });
  loadInfo();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) loadInfo(); }, 60000);
}
