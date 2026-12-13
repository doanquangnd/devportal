/* VPS Portal: hai trang xem chung mọi server — Cảnh báo (đang bật theo từng server + nhật ký gần đây) và Job.
 * Dữ liệu lấy từ fleet.js; không trang nào bắt đầu deploy. Nút "Xem log" đọc server từ data-srv của chính nút. */
import { $, ago, esc, tag } from './core.js';
import { currentSub, followJob } from './manage.js';
import { allJobs, fleetState, indeterminate, jobTag, reloadServer, spanText } from './fleet.js';
import { href as routeHref } from './router.js';

let ctx = null;          // { cur(), servers() }

const LOG_ROWS = 20;
const KIND_TAG = { fire: ['bad', 'lỗi'], remind: ['warn', 'vẫn lỗi'], ok: ['ok', 'ổn'] };
const firstLine = (s) => String(s ?? '').split('\n')[0].trim();
const when = (t) => new Date(t * 1000).toLocaleString('vi-VN');

/** Tổng số cảnh báo đang bật trên mọi server có dữ liệu cảnh báo (số liệu mới hoặc lần đo trước của server vừa mất kết nối). */
export function alertTotal(st) {
  return Object.values(st).reduce((n, rec) => n + (rec?.alerts?.active?.length || 0), 0);
}

/** Dòng báo server không đọc được: mất kết nối, hoặc phần dữ liệu này tải lỗi. */
function problem(rec, key, what) {
  if (rec?.err?.[key]) return `<div class="err">Không tải được ${what}: ${esc(rec.err[key])}</div>`;
  if (rec?.live === false) return `<div>${tag('bad', 'Mất kết nối')} <span class="muted small">${esc(firstLine(rec.error))}${rec[key] ? '; hiện số liệu lần cuối' : ''}</span></div>`;
  return '';
}

/** Trang Cảnh báo: cảnh báo đang bật gom theo server, rồi nhật ký gần đây (20 mục mới nhất của mọi server). */
export function alertsPage(st, servers) {
  const total = alertTotal(st);
  const groups = servers.map((s) => {
    const rec = st[s.id];
    const act = rec?.alerts?.active;
    const body = !rec || rec.live == null ? '<div class="muted">đang tải…</div>'
      : problem(rec, 'alerts', 'cảnh báo') + (act ? (act.length
        ? `<ul class="plain">${act.map((a) => `<li>${tag('bad', 'lỗi')} ${esc(a.text)} <span class="muted small">từ ${esc(ago(a.since))}</span></li>`).join('')}</ul>`
        : '<div class="muted">Không có cảnh báo</div>') : '');
    return `<div class="fp-head"><h3>${esc(s.name)} <span class="mono small muted">${esc(s.host)}:${esc(s.port)}</span></h3>
        <a class="btn sm" href="${esc(routeHref('monitor', { srv: s.id }))}">Quy tắc cảnh báo</a></div>${body}`;
  });
  const log = [];
  for (const s of servers) for (const l of st[s.id]?.alerts?.log || []) log.push({ s, l });
  log.sort((a, b) => b.l.t - a.l.t);
  const logHtml = log.length
    ? `<div class="scroll"><table><tr><th>Lúc</th><th>Server</th><th>Loại</th><th>Nội dung</th></tr>${log.slice(0, LOG_ROWS).map(({ s, l }) => `<tr>
        <td class="small nowrap">${esc(when(l.t))}</td><td class="mono small">${esc(s.name)}</td>
        <td>${KIND_TAG[l.kind] ? tag(...KIND_TAG[l.kind]) : ''}</td><td class="small">${esc(l.text)}</td></tr>`).join('')}</table></div>`
    : '<div class="muted">Chưa có sự kiện.</div>';
  return `<div class="chart-head"><h2>Cảnh báo đang bật</h2>${total ? tag('bad', `${total} cảnh báo`) : tag('ok', 'Không có cảnh báo')}</div>
    ${servers.length ? groups.join('') : '<div class="muted">Chưa có server nào.</div>'}
    <h3 class="invh">Gần đây</h3>${logHtml}`;
}

/** Trang Job: việc của mọi server, mới nhất trước; job đang chạy hiện thanh chạy không xác định (D-07). */
export function jobsPage(st, servers, now = Date.now() / 1000) {
  const problems = servers.map((s) => problem(st[s.id], 'jobs', `job của ${s.name}`)).filter(Boolean);
  const list = allJobs(st, servers);
  const rows = list.map(({ srv, j }) => {
    const running = j.state === 'running';
    const dur = running ? indeterminate(j, now) : j.end ? esc(spanText(j.end - j.start)) : '<span class="muted">–</span>';
    return `<tr><td>${esc(j.title)}</td><td class="mono small">${esc(srv.name)}</td>
      <td>${jobTag(j.state)}${j.code ? ` <span class="muted small">mã ${esc(j.code)}</span>` : ''}</td>
      <td class="small nowrap">${esc(ago(j.start))}<div class="muted">${esc(when(j.start))}</div></td><td class="small">${dur}</td>
      <td><button type="button" class="sm" data-act="log" data-srv="${esc(srv.id)}" data-job="${esc(j.id)}" data-title="${esc(j.title)}">Xem log</button></td></tr>`;
  }).join('');
  const loading = servers.some((s) => st[s.id]?.live == null);
  return `<div class="chart-head"><h2>Job gần đây</h2><span class="muted small">${list.length ? list.length + ' job' : ''}</span></div>
    ${problems.map((p) => `<div class="fp-problem">${p}</div>`).join('')}
    ${list.length ? `<div class="scroll"><table><tr><th>Job</th><th>Server</th><th>Trạng thái</th><th>Bắt đầu</th><th>Thời lượng</th><th></th></tr>${rows}</table></div>`
      : `<div class="muted">${loading ? 'đang tải…' : 'Chưa có job nào.'}</div>`}
    <p class="note">Job chạy bằng systemd-run trên VPS, rớt mạng vẫn tiếp tục.</p>`;
}

function render() {
  const servers = ctx.servers?.() || [];
  const st = fleetState();
  if (currentSub() === 'alerts') $('#c-alerts-all').innerHTML = alertsPage(st, servers);
  else if (currentSub() === 'jobs') $('#c-jobs-all').innerHTML = jobsPage(st, servers);
}

export function initFleetPages(c) {
  ctx = c;
  document.addEventListener('vps:fleet', () => {
    render();
    // huy hiệu ở menu đếm cảnh báo của mọi server (thay cho số của riêng server đang chọn)
    document.dispatchEvent(new CustomEvent('vps:alerts', { detail: alertTotal(fleetState()) }));
  });
  document.addEventListener('vps:sub', (e) => { if (e.detail.sub === 'alerts' || e.detail.sub === 'jobs') render(); });
  // job của server đang chọn vừa xong: đọc lại server đó để trang Job / Cảnh báo / Tổng quan không cũ
  document.addEventListener('vps:job-done', () => { if (ctx.cur()) reloadServer(ctx.cur()); });
  $('[data-pane=jobs]').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act=log]');
    if (b && b.dataset.srv) followJob(b.dataset.job, b.dataset.title, true, b.dataset.srv);
  });
}
