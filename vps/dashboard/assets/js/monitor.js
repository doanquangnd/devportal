/* VPS Portal: tab Giám sát — biểu đồ lịch sử (uPlot), tình trạng app, cảnh báo Telegram.
 * Số liệu do timer vpsctl-collect trên VPS thu mỗi phút; ở đây chỉ đọc (metrics <khoảng>). */
import uPlot from '../vendor/uPlot.esm.js';
import { $, ask, esc, fmtBytes, get, post, tag, toast, toastResult } from './core.js';
import { followJob } from './manage.js';

const RANGES = ['1h', '6h', '24h', '7d'];
const RANGE_LABEL = { '1h': '1 giờ', '6h': '6 giờ', '24h': '24 giờ', '7d': '7 ngày' };
const fmtPct = (v) => (v == null ? '–' : (+v).toFixed(v < 10 ? 1 : 0) + '%');
const fmtMs = (v) => (v == null ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : (v < 10 && v % 1 ? (+v).toFixed(1) : Math.round(v)) + ' ms');
const fmtCount = (v) => (v == null ? '–' : (v < 10 && v % 1 ? (+v).toFixed(1) : Math.round(v).toLocaleString('vi-VN')));
const fmtRate = (v) => (v == null ? '–' : fmtBytes(v) + '/s');
const FMT = { pct: fmtPct, bytes: fmtBytes, ms: fmtMs, count: fmtCount, rate: fmtRate };
const BYTE_INCRS = [1, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4].flatMap((b) => [1, 2, 4, 8, 16, 32, 64, 128, 256, 512].map((k) => k * b)).sort((a, b) => a - b);

/* số đếm (request, lỗi): vạch chia là số nguyên */
const COUNT_INCRS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
/* Mỗi biểu đồ một đơn vị, một trục y. prefix = một series mỗi thực thể (app / dịch vụ), màu theo thứ tự thực thể cố định. */
const CHARTS = [
  { id: 'cpu', title: 'CPU (% cả máy)', unit: 'pct', max: 100, metrics: ['cpu.pct', 'cpu.steal'], labels: { 'cpu.pct': 'Đang dùng', 'cpu.steal': 'Bị host giành (steal)' } },
  { id: 'mem', title: 'RAM và swap', unit: 'bytes', metrics: ['mem.used', 'mem.cache', 'swap.used'], labels: { 'mem.used': 'Đang dùng', 'mem.cache': 'Cache', 'swap.used': 'Swap' } },
  { id: 'appmem', title: 'RAM theo app', unit: 'bytes', prefix: 'app.mem.', order: 'apps' },
  { id: 'req', title: 'Request mỗi phút theo app', unit: 'count', prefix: 'app.req.', order: 'apps' },
  { id: 'rt', title: 'Thời gian xử lý trung bình theo app (nginx)', unit: 'ms', prefix: 'app.rt.', order: 'apps' },
  { id: 'err', title: 'Lỗi 5xx mỗi phút theo app', unit: 'count', prefix: 'app.s5.', order: 'apps' },
  { id: 'svc', title: 'RAM theo dịch vụ', unit: 'bytes', prefix: 'svc.mem.', order: 'svc' },
  { id: 'net', title: 'Mạng', unit: 'rate', metrics: ['net.rx', 'net.tx'], labels: { 'net.rx': 'Nhận', 'net.tx': 'Gửi' } },
];

let ctx = null;
let range = localStorage.getItem('vps.range') || '1h';
if (!RANGES.includes(range)) range = '1h';
let hist = null;
const plots = {};
const order = { apps: [], svc: [] };
let timer = null;
let alertsData = null;

const sid = () => encodeURIComponent(ctx.cur());

function theme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return { series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v('--s' + i)), ink2: v('--muted'), grid: v('--grid'), axis: v('--axis') };
}
const dark = () => matchMedia('(prefers-color-scheme: dark)').matches;

function seriesFor(def) {
  if (!hist?.series) return [];
  if (!def.prefix) return def.metrics.filter((n) => n in hist.series);
  const list = order[def.order];
  const names = Object.keys(hist.series).filter((n) => n.startsWith(def.prefix));
  const rank = (n) => { const i = list.indexOf(n.slice(def.prefix.length)); return i < 0 ? 99 : i; };
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 8);
}
function colorFor(def, name, idx) {
  if (!def.prefix) return idx;
  const i = order[def.order].indexOf(name.slice(def.prefix.length));
  return i >= 0 && i < 8 ? i : Math.min(idx, 7);
}
function fmtTick(ts) {
  const d = new Date(ts * 1000);
  const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return range === '7d' ? (d.getHours() === 0 && d.getMinutes() === 0 ? `${d.getDate()}/${d.getMonth() + 1}` : `${d.getDate()}/${d.getMonth() + 1} ${hm}`) : hm;
}
const lastOf = (a) => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };

function drawChart(def) {
  const box = $('#mc-' + def.id + ' .plot');
  if (!box) return;
  const names = seriesFor(def);
  const has = names.some((n) => hist.series[n].some((v) => v != null));
  const key = names.join('|') + '#' + range + '#' + dark();
  const p = plots[def.id];
  if (!has) {
    if (p) { p.u.destroy(); delete plots[def.id]; }
    box.innerHTML = '<div class="empty muted">chưa có dữ liệu trong khoảng này</div>';
    return;
  }
  const data = [hist.ts, ...names.map((n) => hist.series[n])];
  if (p && p.key === key) { p.u.setData(data); return; }
  if (p) p.u.destroy();
  box.innerHTML = '';
  const t = theme();
  const fmt = FMT[def.unit];
  const axis = { stroke: t.ink2, font: '12px system-ui, sans-serif', grid: { stroke: t.grid, width: 1 }, ticks: { stroke: t.axis, width: 1, size: 4 } };
  const u = new uPlot({
    width: Math.max(260, box.clientWidth), height: 190, padding: [8, 20, 0, 0],
    cursor: { points: { size: 8 }, drag: { x: true, y: false } },
    scales: { y: { range: (_u, _min, max) => [0, def.max ?? (def.unit === 'count' ? Math.max(5, Math.ceil(max * 1.12)) : max > 0 ? max * 1.12 : 1)] } },
    axes: [{ ...axis, values: (_u, vals) => vals.map(fmtTick) },
      { ...axis, size: 76, values: (_u, vals) => vals.map((v) => fmt(v)), ...(def.unit === 'bytes' || def.unit === 'rate' ? { incrs: BYTE_INCRS } : def.unit === 'count' ? { incrs: COUNT_INCRS } : {}) }],
    legend: { live: true },
    series: [
      { label: 'Lúc', value: (_u, ts) => (ts == null ? '' : new Date(ts * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })) },
      ...names.map((n, i) => ({
        label: def.labels?.[n] ?? n.slice(def.prefix?.length ?? 0),
        stroke: t.series[colorFor(def, n, i)], width: 2, points: { size: 6 },
        value: (uu, v, si, idx) => fmt(idx == null ? lastOf(uu.data[si]) : v),
      })),
    ],
  }, data, box);
  plots[def.id] = { u, key };
}

/** Bảng số liệu của một biểu đồ (thay cho việc chỉ đọc bằng màu / di chuột). */
function tableView(def) {
  const names = seriesFor(def);
  const fmt = FMT[def.unit];
  const rows = hist.ts.map((ts, i) => [ts, names.map((n) => hist.series[n][i])]).filter(([, vs]) => vs.some((v) => v != null)).reverse().slice(0, 200);
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform" style="min-width:min(720px,94vw)">
    <div class="head"><b></b></div>
    <div class="scroll" style="max-height:60vh"><table><thead><tr><th>Lúc</th>${names.map(() => '<th class="num"></th>').join('')}</tr></thead>
      <tbody>${rows.map(([ts, vs]) => `<tr><td class="small">${new Date(ts * 1000).toLocaleString('vi-VN')}</td>${vs.map((v) => `<td class="num">${esc(fmt(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="actions" style="justify-content:flex-end"><button value="cancel">Đóng</button></div></form>`;
  d.querySelector('.head b').textContent = def.title + ' · ' + RANGE_LABEL[range];
  d.querySelectorAll('thead th.num').forEach((th, i) => { th.textContent = def.labels?.[names[i]] ?? names[i].slice(def.prefix?.length ?? 0); });
  d.showModal();
}

/* ---------- tình trạng app (mẫu mới nhất) ---------- */
function upTag(x) {
  if (x.hc == null) return tag('', 'chưa đo');
  if (x.hc === 0) return tag('bad', '● không phản hồi');
  if (x.hc >= 500) return tag('bad', '● ' + x.hc);
  if (x.hc >= 400) return tag('warn', '▲ ' + x.hc);
  return tag('ok', '✓ ' + x.hc);
}
function renderNow() {
  const box = $('#m-now');
  const L = hist?.last;
  if (!hist?.ok) { box.innerHTML = `<h2>Tình trạng</h2><div class="err">${esc(hist?.error || 'đang tải…')}</div>`; return; }
  const on = hist.collector === 'active';
  const head = `<div class="chart-head"><h2>Tình trạng app</h2><div>${on
    ? `<span class="muted small">thu mỗi phút${hist.collect_ms ? ` (${hist.collect_ms} ms)` : ''} · mẫu lúc ${L ? new Date(L.t * 1000).toLocaleTimeString('vi-VN') : '–'}</span>`
    : '<button type="button" class="sm primary" data-m="install">Bật thu số liệu</button>'}</div></div>`;
  if (!on) {
    box.innerHTML = head + `<div class="banner">Chưa bật thu số liệu trên VPS. Bấm "Bật thu số liệu": cài timer <span class="mono">vpsctl-collect</span> (mỗi phút, ~0,1 s CPU),
      thêm định dạng log nginx có thời gian xử lý, reload nginx (không gián đoạn).</div>`;
    return;
  }
  const apps = Object.entries(L?.app || {});
  box.innerHTML = head + (apps.length ? `<div class="scroll"><table>
    <tr><th>App</th><th>Health</th><th class="num">Phản hồi</th><th class="num">Request/phút</th><th class="num">4xx</th><th class="num">5xx</th><th class="num">Xử lý TB</th><th class="num">RAM</th><th class="num">CPU</th><th>Tiến trình</th></tr>
    ${apps.map(([n, x]) => `<tr><td><b>${esc(n)}</b></td><td>${upTag(x)}</td><td class="num">${fmtMs(x.hms)}</td>
      <td class="num">${fmtCount(x.req)}</td><td class="num">${fmtCount(x.s4)}</td>
      <td class="num">${x.s5 ? tag('bad', '● ' + x.s5) : fmtCount(x.s5)}</td><td class="num">${fmtMs(x.rt)}</td>
      <td class="num">${x.mem ? fmtBytes(x.mem) : '–'}</td><td class="num">${fmtPct(x.cpu)}</td>
      <td>${x.state ? (x.state === 'active' ? tag('ok', '✓ chạy') : tag(x.enabled === 'enabled' ? 'bad' : '', (x.enabled === 'enabled' ? '● ' : '') + x.state)) : '<span class="muted">static</span>'}${x.restarts ? ' ' + tag('warn', '▲ ' + x.restarts + ' lần restart') : ''}</td></tr>`).join('')}
    </table></div>` : '<div class="muted">Chưa có app.</div>');
}

/* ---------- cảnh báo ---------- */
async function loadAlerts() {
  const r = await get('alerts', '&id=' + sid()).catch((e) => ({ ok: false, error: e.message }));
  alertsData = r;
  const box = $('#m-alerts');
  if (!r.ok) { box.innerHTML = `<h2>Cảnh báo</h2><div class="err">${esc(r.error)}</div>`; return; }
  const c = r.config;
  const n = (k, label, unit, lo, hi) => `<label class="thr"><span>${label}</span><span><input type="number" name="${k}" value="${esc(c[k])}" min="${lo}" max="${hi}"> ${unit}</span></label>`;
  const kindTag = { fire: tag('bad', '● lỗi'), remind: tag('warn', '▲ vẫn lỗi'), ok: tag('ok', '✓ ổn') };
  box.innerHTML = `<div class="chart-head"><h2>Cảnh báo qua Telegram</h2><div>${c.enabled ? tag('ok', '✓ đang gửi Telegram') : tag('', 'chưa bật gửi')}</div></div>
    ${r.tg_error ? `<div class="banner">Gửi Telegram lỗi: ${esc(r.tg_error)} (sẽ thử lại mỗi phút)</div>` : ''}
    ${r.alert_error ? `<div class="banner">Lỗi khi xét cảnh báo: <span class="mono">${esc(r.alert_error)}</span></div>` : ''}
    <h3 class="invh">Đang có vấn đề</h3>
    ${r.active.length ? `<ul class="plain">${r.active.map((a) => `<li>${tag('bad', 'lỗi')} ${esc(a.text)} <span class="muted small">từ ${new Date(a.since * 1000).toLocaleString('vi-VN')}</span></li>`).join('')}</ul>` : `<div>${tag('ok', 'Không có')}</div>`}
    <h3 class="invh">Gần đây</h3>
    ${r.log.length ? `<div class="scroll" style="max-height:220px"><table>${r.log.map((l) => `<tr><td class="small nowrap">${new Date(l.t * 1000).toLocaleString('vi-VN')}</td><td>${kindTag[l.kind] || ''}</td><td class="small">${esc(l.text)}</td></tr>`).join('')}</table></div>` : '<div class="muted">Chưa có sự kiện.</div>'}
    <h3 class="invh">Cấu hình (lưu trên VPS, gửi thẳng từ VPS)</h3>
    <form id="alertForm" class="newform" autocomplete="off">
      <label class="fld"><span>Bot token (từ @BotFather)</span><input type="password" name="telegram_token" placeholder="${c.telegram_token ? esc(c.telegram_token) + ' (để trống = giữ)' : '123456:ABC…'}"></label>
      <label class="fld"><span>Chat ID (nhắn bot rồi xem getUpdates, hoặc @kenh)</span><input type="text" name="chat_id" value="${esc(c.chat_id)}"></label>
      <div class="thrgrid">
        ${n('ram_avail_pct', 'RAM trống dưới (5 phút)', '%', 1, 50)}${n('swap_pct', 'Swap dùng trên (10 phút)', '%', 10, 100)}
        ${n('disk_pct', 'Ổ đĩa dùng trên', '%', 50, 99)}${n('cpu_pct', 'CPU trên (15 phút)', '%', 50, 100)}
        ${n('down_minutes', 'App không phản hồi', 'phút', 1, 60)}${n('ssl_days', 'Chứng chỉ còn dưới', 'ngày', 1, 60)}
        ${n('remind_hours', 'Nhắc lại sau', 'giờ', 1, 72)}
      </div>
      <label><input type="checkbox" name="enabled" ${c.enabled ? 'checked' : ''} style="width:auto"> Gửi cảnh báo qua Telegram</label>
      <div class="muted small">Luôn có: dịch vụ đang bật mà dừng/failed, tiến trình app dừng, job (cài đặt/deploy) lỗi. Sự kiện được ghi lại kể cả khi chưa bật gửi.</div>
      <div class="actions" style="justify-content:flex-end"><button type="button" data-m="test">Gửi thử</button><button type="submit" class="primary">Lưu</button></div>
    </form>`;
  $('#alertForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const body = { enabled: f.get('enabled') === 'on', chat_id: f.get('chat_id').trim() };
    if (f.get('telegram_token').trim()) body.telegram_token = f.get('telegram_token').trim();
    for (const k of ['ram_avail_pct', 'swap_pct', 'disk_pct', 'cpu_pct', 'down_minutes', 'ssl_days', 'remind_hours']) body[k] = +f.get(k);
    const r2 = await post('alert-config', { id: ctx.cur(), config: body });
    toastResult(r2);
    if (r2.ok) loadAlerts();
  });
}

/* ---------- tải + vẽ ---------- */
async function loadMetrics() {
  try {
    hist = await get('metrics', `&id=${sid()}&range=${range}`);
  } catch (e) { hist = { ok: false, error: e.message }; }
  if (hist.ok) {
    order.apps = Object.keys(hist.last?.app || {}).sort();
    order.svc = Object.keys(hist.last?.svc || {}).map((u) => u.replace(/\.service$/, ''));
    CHARTS.forEach(drawChart);
  } else {
    CHARTS.forEach((d) => { const b = $('#mc-' + d.id + ' .plot'); if (b) b.innerHTML = `<div class="empty err">${esc(hist.error)}</div>`; });
  }
  renderNow();
}

export function loadMonitor() {
  const box = $('#m-charts');
  if (!box.dataset.ready) {
    box.dataset.ready = '1';
    box.innerHTML = `<div class="chart-head"><h2>Lịch sử</h2><div class="segs" id="m-ranges" role="group" aria-label="Khoảng thời gian">
        ${RANGES.map((r) => `<button type="button" class="seg${r === range ? ' on' : ''}" data-range="${r}" aria-pressed="${r === range}">${RANGE_LABEL[r]}</button>`).join('')}</div></div>
      <div class="charts">${CHARTS.map((d) => `<figure class="chart" id="mc-${d.id}"><figcaption class="chart-head" style="margin:0 0 4px"><span>${esc(d.title)}</span>
        <button type="button" class="sm linkbtn" data-table="${d.id}">Bảng</button></figcaption><div class="plot"></div></figure>`).join('')}</div>`;
    new ResizeObserver(() => {
      Object.entries(plots).forEach(([id, p]) => {
        const w = $('#mc-' + id + ' .plot').clientWidth;
        if (w > 0 && Math.abs(w - p.u.width) > 4) p.u.setSize({ width: w, height: 190 });
      });
    }).observe(box);
  }
  loadMetrics();
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden && !$('#tab-server [data-pane=monitor]').hidden) loadMetrics(); }, 60000);
}

export function resetMonitor() {
  Object.values(plots).forEach((p) => p.u.destroy());
  Object.keys(plots).forEach((k) => delete plots[k]);
  const box = $('#m-charts');
  if (box) { box.innerHTML = ''; delete box.dataset.ready; }
  hist = null;
}

export function initMonitor(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => { if (e.detail.sub === 'monitor') loadMonitor(); else if (e.detail.sub === 'alerts') loadAlerts(); });
  const onClick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.range && b.dataset.range !== range) {
      range = b.dataset.range;
      localStorage.setItem('vps.range', range);
      document.querySelectorAll('#m-ranges .seg').forEach((x) => { const on = x.dataset.range === range; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
      loadMetrics();
    } else if (b.dataset.table) {
      if (hist?.ok) tableView(CHARTS.find((d) => d.id === b.dataset.table));
    } else if (b.dataset.m === 'install') {
      if (!(await ask({ title: 'Bật thu số liệu trên VPS?', ok: 'Bật', body: 'Cài timer vpsctl-collect (mỗi phút, ~0,1 giây CPU), thêm định dạng log nginx có thời gian xử lý, cập nhật vhost app.', impact: ['nginx reload (không gián đoạn)'] }))) return;
      const r = await post('job', { id: ctx.cur(), kind: 'monitor-install', params: [] });
      if (!r.ok) { toastResult(r); return; }
      followJob(r.job, r.title);
    } else if (b.dataset.m === 'test') {
      const r = await post('alert-test', { id: ctx.cur() });
      toastResult(r);
      loadAlerts();
    }
  };
  $('[data-pane=monitor]').addEventListener('click', onClick);
  $('[data-pane=alerts]').addEventListener('click', onClick);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (hist?.ok) CHARTS.forEach(drawChart); });
}
