/* VPS Portal: trang Giám sát — sáu ô chỉ số, biểu đồ lịch sử (uPlot), tình trạng app, cảnh báo Telegram.
 * Số liệu do timer vpsctl-collect trên VPS thu mỗi phút; ở đây chỉ đọc (metrics <khoảng>).
 * Phần thuần (kpiTiles, seriesFor, dark…) không đụng DOM khi import, chạy được dưới node để test. */
import uPlot from '../vendor/uPlot.esm.js';
import { $, ask, esc, fmtBytes, get, pct, post, svcLabel, svcLevel, tag, toast, toastResult } from './core.js';
import { followJob, serviceActions } from './manage.js';
import { barLevel, barSvg } from './fleet.js';
import { icon } from './icons.js';
import { hasFeature } from './agent.js';

const RANGES = ['1h', '6h', '24h', '7d'];
const RANGE_LABEL = { '1h': '1 giờ', '6h': '6 giờ', '24h': '24 giờ', '7d': '7 ngày' };
const fmtPct = (v) => (v == null ? '–' : (+v).toFixed(v < 10 ? 1 : 0) + '%');
const fmtMs = (v) => (v == null ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : (v < 10 && v % 1 ? (+v).toFixed(1) : Math.round(v)) + ' ms');
const fmtCount = (v) => (v == null ? '–' : (v < 10 && v % 1 ? (+v).toFixed(1) : Math.round(v).toLocaleString('vi-VN')));
const fmtRate = (v) => (v == null ? '–' : fmtBytes(v) + '/s');
const fmtLoad = (v) => (v == null ? '–' : (+v).toFixed(2));
const FMT = { pct: fmtPct, bytes: fmtBytes, ms: fmtMs, count: fmtCount, rate: fmtRate, load: fmtLoad };
const BYTE_INCRS = [1, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4].flatMap((b) => [1, 2, 4, 8, 16, 32, 64, 128, 256, 512].map((k) => k * b)).sort((a, b) => a - b);

/* số đếm (request, lỗi): vạch chia là số nguyên */
const COUNT_INCRS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
/* Hai biểu đồ chính theo đặc tả (MON-01). metrics = các đường cố định, prefix = thêm một đường mỗi app.
 * scales / units: đường nào nằm ở trục nào và đơn vị riêng (CPU % ở trục trái, tải ở trục phải). legend: chú thích màu dưới tiêu đề. */
export const MAIN_CHARTS = [
  { id: 'cpuload', title: 'CPU và tải', unit: 'pct', max: 100, metrics: ['cpu.pct', 'load'], labels: { 'cpu.pct': 'CPU (%)', load: 'Tải 1 phút' },
    scales: { load: 'load' }, units: { load: 'load' }, legend: true },
  { id: 'ramcomp', title: 'RAM theo thành phần (cgroup)', unit: 'bytes', metrics: ['ram.mysql', 'ram.nginx', 'ram.phpfpm'], prefix: 'ram.app.', order: 'apps',
    labels: { 'ram.mysql': 'MySQL', 'ram.nginx': 'nginx', 'ram.phpfpm': 'PHP-FPM' }, legend: true, needs: 'ram' },
];
/* Các biểu đồ còn lại (trong mục "Biểu đồ khác"). Mỗi biểu đồ một đơn vị, một trục y.
 * prefix = một series mỗi thực thể (app / dịch vụ), màu theo thứ tự thực thể cố định. */
export const CHARTS = [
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
/** Giao diện tối? Thuộc tính data-theme trên <html> (ép sáng / tối) thắng, không có thì theo prefers-color-scheme. */
export function dark() {
  const t = document.documentElement?.dataset?.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Tên các đường của một biểu đồ có trong số liệu: đường cố định trước, rồi các đường theo prefix (tối đa 8 màu). */
export function seriesFor(def, h = hist) {
  if (!h?.series) return [];
  const fixed = (def.metrics || []).filter((n) => n in h.series);
  if (!def.prefix) return fixed;
  const list = order[def.order] || [];
  const names = Object.keys(h.series).filter((n) => n.startsWith(def.prefix));
  const rank = (n) => { const i = list.indexOf(n.slice(def.prefix.length)); return i < 0 ? 99 : i; };
  return [...fixed, ...names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))].slice(0, 8);
}
function colorFor(def, name, idx) {
  const fixed = def.metrics ? def.metrics.indexOf(name) : -1;
  if (fixed >= 0) return fixed;
  if (!def.prefix) return idx;
  const i = (order[def.order] || []).indexOf(name.slice(def.prefix.length));
  return Math.min((def.metrics?.length ?? 0) + (i >= 0 ? i : idx), 7);
}
const labelOf = (def, n) => def.labels?.[n] ?? (def.prefix && n.startsWith(def.prefix) ? n.slice(def.prefix.length) : n);
const scaleOf = (def, n) => def.scales?.[n] ?? 'y';
const fmtOf = (def, n) => FMT[def.units?.[n] ?? def.unit];
function fmtTick(ts) {
  const d = new Date(ts * 1000);
  const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return range === '7d' ? (d.getHours() === 0 && d.getMinutes() === 0 ? `${d.getDate()}/${d.getMonth() + 1}` : `${d.getDate()}/${d.getMonth() + 1} ${hm}`) : hm;
}
const lastOf = (a) => { for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i]; return null; };

/* ---------- sáu ô chỉ số hiện tại (UI-07) ---------- */
const REMARK = { '': ['ok', 'ổn'], warn: ['warn', 'gần ngưỡng'], bad: ['bad', 'cao'] };
const splitBytes = (b) => { const [n, u] = fmtBytes(b).split(' '); return [n, u]; };

function tileHtml(t) {
  const remark = t.cls ? tag(t.cls, t.remark, t.hint || '') : `<span class="muted small">${esc(t.remark)}</span>`;
  return `<div class="kpi tile" data-kpi="${t.key}"><div class="kpi-label">${esc(t.label)}</div>
    <div class="t-val"><span class="t-num">${esc(t.value)}</span>${t.unit ? `<span class="t-unit">${esc(t.unit)}</span>` : ''}</div>
    <div class="t-remark">${remark}</div>${t.detail ? `<div class="kpi-sub">${t.detail}</div>` : ''}${t.bar || ''}</div>`;
}

/** Sáu ô theo thứ tự CPU, Tải, RAM, Swap, Đĩa, Mạng. Mỗi ô: value + unit + remark (mức màu từ barLevel: xanh dưới 70%, cam từ 70, đỏ từ 85). */
export function kpiTiles(d, netPrev = null) {
  const lv = (p) => barLevel(p);
  const level = (key, label, p, extra) => {
    const l = lv(p), [cls, text] = REMARK[l];
    return { key, label, cls, level: l, remark: text, bar: barSvg(p, label), ...extra };
  };
  const m = d.mem || {}, cpus = d.cpus || 1, load = d.load || [];
  const memP = pct(m.used, m.total), swapP = pct(m.swap_used, m.swap_total);
  const root = (d.disks || []).find((x) => x.mount === '/') || (d.disks || [])[0];
  const diskP = root ? pct(root.used, root.total) : 0;
  const cpuP = Math.round(d.cpu?.pct ?? 0);
  const steal = d.cpu?.steal >= 5 ? tag('warn', 'steal ' + d.cpu.steal + '%', 'Host của nhà cung cấp đang giành CPU') : '';
  const ratio = (load[0] ?? 0) / cpus;
  const loadLv = ratio >= 1 ? 'bad' : ratio >= 0.7 ? 'warn' : '';
  const [loadCls, loadText] = REMARK[loadLv];

  let net;
  if (netPrev && d.time > netPrev.time) {
    const dt = d.time - netPrev.time;
    const [n, u] = splitBytes(Math.max(0, (d.net.rx - netPrev.rx) / dt));
    net = { value: '↓ ' + n, unit: u + '/s', remark: '↑ ' + fmtBytes(Math.max(0, (d.net.tx - netPrev.tx) / dt)) + '/s' };
  } else net = { value: '–', unit: '', remark: 'đang đo tốc độ…' };
  net.detail = `tổng: ↓ ${esc(fmtBytes(d.net?.rx))} · ↑ ${esc(fmtBytes(d.net?.tx))}`;

  return [
    level('cpu', 'CPU', cpuP, { value: String(cpuP), unit: '%', detail: `${cpus} nhân${steal ? ' ' + steal : ''}` }),
    { key: 'load', label: 'Tải', value: (load[0] ?? 0).toFixed(2), unit: `/ ${cpus} nhân`, level: loadLv, cls: loadCls, remark: loadText,
      detail: `5 phút ${(load[1] ?? 0).toFixed(2)} · 15 phút ${(load[2] ?? 0).toFixed(2)}` },
    level('ram', 'RAM', memP, { value: String(memP), unit: '%', detail: `${esc(fmtBytes(m.used))} / ${esc(fmtBytes(m.total))} · còn ${esc(fmtBytes(m.available))}` }),
    m.swap_total
      ? level('swap', 'Swap', swapP, { value: String(swapP), unit: '%', detail: `${esc(fmtBytes(m.swap_used))} / ${esc(fmtBytes(m.swap_total))}` })
      : { key: 'swap', label: 'Swap', value: '–', unit: '', level: 'warn', cls: 'warn', remark: 'chưa có swap', hint: 'VPS 2GB nên có swap 2GB', detail: '' },
    root
      ? level('disk', 'Ổ đĩa /', diskP, { value: String(diskP), unit: '%', detail: `${esc(fmtBytes(root.used))} / ${esc(fmtBytes(root.total))} · trống ${esc(fmtBytes(root.free))}` })
      : { key: 'disk', label: 'Ổ đĩa /', value: '–', unit: '', level: '', cls: '', remark: 'chưa có số liệu', detail: '' },
    { key: 'net', label: 'Mạng', level: '', cls: '', ...net },
  ].map((t) => ({ ...t, html: tileHtml(t) }));
}

/** Vẽ sáu ô vào #kpis (app.js gọi mỗi lần có trạng thái mới; netPrev là mốc đo trước để tính tốc độ mạng). */
export function renderKpis(d, netPrev = null) {
  const box = $('#kpis');
  if (box) box.innerHTML = kpiTiles(d, netPrev).map((t) => t.html).join('');
}

/* ---------- biểu đồ ---------- */
const legendHtml = (def, names) => names.map((n, i) =>
  `<li><i class="lg-sw c${colorFor(def, n, i)}"></i><span>${esc(labelOf(def, n))}</span><span class="lg-v mono">${esc(fmtOf(def, n)(lastOf(hist.series[n])))}</span></li>`).join('');

function drawChart(def) {
  const box = $('#mc-' + def.id + ' .plot');
  if (!box) return;
  const names = seriesFor(def);
  const has = names.some((n) => hist.series[n].some((v) => v != null));
  const key = names.join('|') + '#' + range + '#' + dark();
  const p = plots[def.id];
  const lg = def.legend ? $('#mc-' + def.id + ' .legend') : null;
  if (!has) {
    if (p) { p.u.destroy(); delete plots[def.id]; }
    const need = def.needs && !hasFeature(ctx?.status?.(), def.needs);
    box.innerHTML = `<div class="empty muted">${need ? 'cần vpsctl 0.10.0 để đo (cập nhật agent)' : 'chưa có dữ liệu trong khoảng này'}</div>`;
    if (lg) lg.innerHTML = '';
    return;
  }
  if (lg) lg.innerHTML = legendHtml(def, names);
  const data = [hist.ts, ...names.map((n) => hist.series[n])];
  if (p && p.key === key) { p.u.setData(data); return; }
  if (p) p.u.destroy();
  box.innerHTML = '';
  const t = theme();
  const axis = { stroke: t.ink2, font: '12px system-ui, sans-serif', grid: { stroke: t.grid, width: 1 }, ticks: { stroke: t.axis, width: 1, size: 4 } };
  const second = names.some((n) => scaleOf(def, n) === 'load');
  const fmt = FMT[def.unit];
  const u = new uPlot({
    width: Math.max(260, box.clientWidth), height: 190, padding: [8, 20, 0, 0],
    cursor: { points: { size: 8 }, drag: { x: true, y: false } },
    scales: {
      y: { range: (_u, _min, max) => [0, def.max ?? (def.unit === 'count' ? Math.max(5, Math.ceil(max * 1.12)) : max > 0 ? max * 1.12 : 1)] },
      ...(second ? { load: { range: (_u, _min, max) => [0, Math.max(1, max * 1.12)] } } : {}),
    },
    axes: [{ ...axis, values: (_u, vals) => vals.map(fmtTick) },
      { ...axis, size: 76, values: (_u, vals) => vals.map((v) => fmt(v)), ...(def.unit === 'bytes' || def.unit === 'rate' ? { incrs: BYTE_INCRS } : def.unit === 'count' ? { incrs: COUNT_INCRS } : {}) },
      ...(second ? [{ ...axis, scale: 'load', side: 1, size: 56, grid: { show: false }, values: (_u, vals) => vals.map((v) => fmtLoad(v)) }] : [])],
    legend: { live: true, show: !def.legend },
    series: [
      { label: 'Lúc', value: (_u, ts) => (ts == null ? '' : new Date(ts * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })) },
      ...names.map((n, i) => ({
        label: labelOf(def, n), scale: scaleOf(def, n),
        stroke: t.series[colorFor(def, n, i)], width: 2, points: { size: 6 },
        value: (uu, v, si, idx) => fmtOf(def, n)(idx == null ? lastOf(uu.data[si]) : v),
      })),
    ],
  }, data, box);
  plots[def.id] = { u, key };
}

/** Bảng số liệu của một biểu đồ (thay cho việc chỉ đọc bằng màu / di chuột). */
function tableView(def) {
  const names = seriesFor(def);
  const rows = hist.ts.map((ts, i) => [ts, names.map((n) => hist.series[n][i])]).filter(([, vs]) => vs.some((v) => v != null)).reverse().slice(0, 200);
  const d = $('#dlg');
  d.innerHTML = `<form method="dialog" class="newform m-dlg">
    <div class="head"><b></b></div>
    <div class="scroll m-dlg-scroll"><table><thead><tr><th>Lúc</th>${names.map(() => '<th class="num"></th>').join('')}</tr></thead>
      <tbody>${rows.map(([ts, vs]) => `<tr><td class="small">${new Date(ts * 1000).toLocaleString('vi-VN')}</td>${vs.map((v, i) => `<td class="num">${esc(fmtOf(def, names[i])(v))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="actions m-end"><button value="cancel">Đóng</button></div></form>`;
  d.querySelector('.head b').textContent = def.title + ' · ' + RANGE_LABEL[range];
  d.querySelectorAll('thead th.num').forEach((th, i) => { th.textContent = labelOf(def, names[i]); });
  d.showModal();
}

/* ---------- bảng dịch vụ (UI-07) ---------- */
/** Tên tiến trình nghe cổng của một unit (cột Cổng): tên unit, cộng vài tên khác hẳn (ssh→sshd, mysql→mysqld, php8.3-fpm→php-fpm8.3). */
function procNames(unit) {
  const b = unit.replace(/\.service$/, '');
  const php = b.match(/^php([\d.]+)-fpm$/);
  if (php) return ['php-fpm' + php[1], 'php-fpm'];
  return { ssh: ['sshd', 'ssh'], mysql: ['mysqld'], mariadb: ['mariadbd', 'mysqld'] }[b] || (b.startsWith('postgresql') ? ['postgres'] : [b]);
}
/** Phiên bản của một dịch vụ từ status.versions (nginx, PHP-FPM, MySQL / MariaDB, Redis); không biết thì null. */
function versionOf(unit, v) {
  if (!v) return null;
  const b = unit.replace(/\.service$/, '');
  const php = b.match(/^php([\d.]+)-fpm$/);
  if (php) return (v.php_fpm || []).includes(php[1]) ? php[1] : null;
  return { nginx: v.nginx, mysql: v.mysql, mariadb: v.mysql, 'redis-server': v.redis }[b] || null;
}
const portsOf = (unit, ports = []) => {
  const names = procNames(unit);
  return [...new Set(ports.filter((p) => p.proc && names.includes(p.proc)).map((p) => p.port))].sort((a, b) => a - b);
};

/** Bảng Dịch vụ: tên + phiên bản · trạng thái · RAM · restart 24 giờ (metrics.svc_restarts_24h) · cổng · thao tác (serviceActions). */
export function servicesTable(d, metrics) {
  const head = '<div class="chart-head"><h2>Dịch vụ</h2></div>';
  if (!d?.services) return head + '<div class="muted">Chưa có trạng thái server, đang tải…</div>';
  const rs = metrics?.svc_restarts_24h && typeof metrics.svc_restarts_24h === 'object' ? metrics.svc_restarts_24h : null;
  const restart = (unit) => {
    const n = rs?.[unit];
    if (n == null) return '–';
    return n > 0 ? tag('warn', String(n), 'Số lần systemd tự khởi động lại trong 24 giờ qua') : '0';
  };
  const rows = d.services.map((s) => {
    const ver = versionOf(s.unit, d.versions);
    const ports = portsOf(s.unit, d.ports);
    return `<tr><td><b>${esc(s.unit.replace(/\.service$/, ''))}</b>${ver ? ` <span class="mono small muted">${esc(ver)}</span>` : ''}<div class="muted small">${esc(s.desc)}</div></td>
      <td>${tag(svcLevel(s), svcLabel(s))}</td>
      <td class="num">${s.mem != null ? esc(fmtBytes(s.mem)) : '–'}</td>
      <td class="num">${restart(s.unit)}</td>
      <td class="mono">${ports.length ? esc(ports.join(', ')) : '<span class="muted">–</span>'}</td>
      <td>${serviceActions(s)}</td></tr>`;
  }).join('');
  return head + `<div class="scroll"><table class="svc-table"><thead><tr><th>Dịch vụ</th><th>Trạng thái</th><th class="num">RAM</th><th class="num">Restart 24 giờ</th><th>Cổng</th><th>Thao tác</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="note">nginx luôn chạy <span class="mono">nginx -t</span> trước khi reload. Restart 24 giờ đếm số lần systemd tự khởi động lại dịch vụ.</p>`;
}

function renderServices() {
  const box = $('#m-services');
  if (box) box.innerHTML = servicesTable(ctx?.status?.() ?? null, hist?.ok ? hist : null);
}
/** app.js gọi sau mỗi lần có trạng thái mới của server đang chọn. */
export function renderMonitorStatus() { renderServices(); renderApps1h(); }

/* ---------- app trong 1 giờ qua (UI-07) ---------- */
const healthTag = (x) => {
  if (x.hc == null) return tag('unk', 'chưa đo');
  if (x.hc === 0) return tag('bad', 'không phản hồi');
  const t = x.hms != null ? `${x.hc} · ${fmtMs(x.hms)}` : String(x.hc);
  return tag(x.hc >= 500 ? 'bad' : x.hc >= 400 ? 'warn' : 'ok', t);
};
const errCell = (n) => (n == null ? '–' : n > 0 ? tag('bad', String(n)) : '0');

/** Bảng app trong 1 giờ qua: Request · 5xx · p95 · Health. metrics.apps_1h (agent 0.10.0, status có 'app-1h') hoặc,
 *  nếu không, số trung bình phút gần nhất của `apps` (= metrics.last.app) kèm lời nhắc cập nhật agent. */
export function apps1hTable(metrics, apps, status) {
  const a1 = metrics?.apps_1h;
  const fresh = !!a1 && typeof a1 === 'object' && hasFeature(status, 'app-1h');
  const cur = apps || {};
  const names = [...new Set([...(fresh ? Object.keys(a1) : []), ...Object.keys(cur)])].sort();
  if (!names.length) return '<div class="muted">Chưa có app.</div>';
  const dash = '<td class="num">–</td>';
  const rows = names.map((n) => {
    const x = fresh ? (a1[n] ?? { state: cur[n]?.state }) : cur[n] || {};
    const name = `<td><b>${esc(n)}</b></td>`;
    if (x.state === 'inactive') return `<tr>${name}${dash}${dash}${dash}<td>${tag('off', 'Đang tắt', 'App đã dừng, không có số liệu')}</td></tr>`;
    const p95 = !fresh || x.p95 == null ? '–' : x.p95_over ? `&gt; ${Math.round(x.p95)} ms` : esc(fmtMs(x.p95));
    return `<tr>${name}<td class="num">${esc(fmtCount(x.req))}</td><td class="num">${errCell(x.s5)}</td><td class="num">${p95}</td><td>${x.state === 'failed' ? tag('bad', 'Dịch vụ lỗi') + ' ' : ''}${healthTag(x)}</td></tr>`;
  }).join('');
  return `<div class="scroll"><table class="app1h-table"><thead><tr><th>App</th><th class="num">Request</th><th class="num">5xx</th><th class="num">p95</th><th>Health</th></tr></thead><tbody>${rows}</tbody></table></div>`
    + (fresh ? '<p class="note">Request và 5xx cộng trong 60 phút; p95 gộp từ histogram độ trễ nginx; Health là lần đo gần nhất.</p>'
      : '<p class="note">Agent chưa có p95 (cần vpsctl 0.10.0). Đang hiện số liệu phút gần nhất thay cho 1 giờ.</p>');
}

function renderApps1h() {
  const box = $('#m-apps1h');
  if (!box) return;
  const title = '<h2>App trong 1 giờ qua</h2>';
  if (!hist?.ok) { box.innerHTML = `<div class="chart-head">${title}</div><div class="${hist ? 'err' : 'muted'}">${esc(hist?.error || 'đang tải…')}</div>`; return; }
  const L = hist.last;
  const on = hist.collector === 'active';
  const head = `<div class="chart-head">${title}<div>${on
    ? `<span class="muted small">thu mỗi phút${hist.collect_ms ? ` (${hist.collect_ms} ms)` : ''} · mẫu lúc ${L ? new Date(L.t * 1000).toLocaleTimeString('vi-VN') : '–'}</span>`
    : '<button type="button" class="sm primary" data-m="install">Bật thu số liệu</button>'}</div></div>`;
  box.innerHTML = head + (on ? apps1hTable(hist, L?.app, ctx?.status?.() ?? null)
    : `<div class="banner">Chưa bật thu số liệu trên VPS. Bấm "Bật thu số liệu": cài timer <span class="mono">vpsctl-collect</span> (mỗi phút, ~0,1 s CPU),
      thêm định dạng log nginx có thời gian xử lý, reload nginx (không gián đoạn).</div>`);
}

/* ---------- cảnh báo: quy tắc bật / tắt, ngưỡng và Telegram (MON-02) ---------- */
const v = (x) => (x == null ? '?' : x);
/** Tám luật theo khoá của agent (cfg.rules). Nhãn lấy ngưỡng thật của server; svc mang ghi chú D-06 (chưa phân biệt dừng có chủ đích). */
const RULES = [
  { key: 'site', name: 'Site không phản hồi', label: (c) => `Site không phản hồi (health lỗi ${v(c.down_minutes)} lần liên tiếp)` },
  { key: 'ram', name: 'RAM', label: (c) => `RAM trên ${c.ram_avail_pct == null ? '?' : 100 - c.ram_avail_pct}% trong 5 phút` },
  { key: 'disk', name: 'Đĩa', label: (c) => `Đĩa trên ${v(c.disk_pct)}%` },
  { key: 'svc', name: 'Dịch vụ dừng bất thường', label: () => 'Dịch vụ dừng bất thường',
    note: 'Báo cả khi dịch vụ bị dừng từ dashboard; bản này chưa phân biệt dừng có chủ đích.' },
  { key: 'ssl', name: 'SSL', label: (c) => `SSL còn dưới ${v(c.ssl_days)} ngày` },
  { key: 'job', name: 'Deploy lỗi', label: () => 'Deploy lỗi hoặc tự rollback (mọi job lỗi)' },
];
const RULES_OTHER = [
  { key: 'swap', name: 'Swap', label: (c) => `Swap trên ${v(c.swap_pct)}% trong 10 phút` },
  { key: 'cpu', name: 'CPU', label: (c) => `CPU trên ${v(c.cpu_pct)}% trong 15 phút` },
];
const RULE_NAME = Object.fromEntries([...RULES, ...RULES_OTHER].map((r) => [r.key, r.name]));

/** Thẻ quy tắc: công tắc native role="switch" (Space bật / tắt, nhãn không đổi theo trạng thái), nút "Gửi thử tin nhắn"
 *  và mục thu gọn "Ngưỡng và Telegram". srv = server của thẻ, gắn vào từng nút để thao tác luôn đúng server đã hiện. */
export function rulesCard(c, status, srv = ctx?.cur?.() ?? '') {
  const can = !!c.rules && typeof c.rules === 'object' && hasFeature(status, 'alert-rules');
  const row = (r) => `<li class="rule"><label class="rule-row"><input type="checkbox" role="switch" data-rule="${r.key}" data-srv="${esc(srv)}"${c.rules?.[r.key] !== false ? ' checked' : ''}${can ? '' : ' disabled'}${r.note ? ` aria-describedby="rn-${r.key}"` : ''}>
    <span class="rule-t">${esc(r.label(c))}</span></label>${r.note ? `<p class="rule-note muted small" id="rn-${r.key}">${esc(r.note)}</p>` : ''}</li>`;
  const n = (k, label, unit, lo, hi) => `<label class="thr"><span>${label}</span><span><input type="number" name="${k}" value="${esc(c[k])}" min="${lo}" max="${hi}"> ${unit}</span></label>`;
  return `${can ? '' : '<p class="note">Agent chưa hỗ trợ bật / tắt từng quy tắc (cần vpsctl 0.10.0): các cảnh báo này luôn bật. Cập nhật agent bằng install-remote.sh để dùng công tắc.</p>'}
    <ul class="rules">${RULES.map(row).join('')}</ul>
    <h3 class="rule-group">Khác</h3>
    <ul class="rules">${RULES_OTHER.map(row).join('')}</ul>
    <div class="actions rule-test"><button type="button" data-m="test" data-srv="${esc(srv)}">Gửi thử tin nhắn</button></div>
    <details class="sec" id="m-thr"><summary>${icon('chevron-down', 'sec-chev')}<span class="sec-t">Ngưỡng và Telegram</span><span class="muted small">lưu trên VPS, gửi thẳng từ VPS</span></summary>
      <div class="sec-b"><form id="alertForm" class="newform" autocomplete="off" data-srv="${esc(srv)}">
        <label class="fld"><span>Bot token (từ @BotFather)</span><input type="password" name="telegram_token" placeholder="${c.telegram_token ? esc(c.telegram_token) + ' (để trống = giữ)' : '123456:ABC…'}"></label>
        <label class="fld"><span>Chat ID (nhắn bot rồi xem getUpdates, hoặc @kenh)</span><input type="text" name="chat_id" value="${esc(c.chat_id)}"></label>
        <div class="thrgrid">
          ${n('ram_avail_pct', 'RAM trống dưới (5 phút)', '%', 1, 50)}${n('swap_pct', 'Swap dùng trên (10 phút)', '%', 10, 100)}
          ${n('disk_pct', 'Ổ đĩa dùng trên', '%', 50, 99)}${n('cpu_pct', 'CPU trên (15 phút)', '%', 50, 100)}
          ${n('down_minutes', 'App không phản hồi', 'phút', 1, 60)}${n('ssl_days', 'Chứng chỉ còn dưới', 'ngày', 1, 60)}
          ${n('remind_hours', 'Nhắc lại sau', 'giờ', 1, 72)}
        </div>
        <label class="check-row"><input type="checkbox" name="enabled" ${c.enabled ? 'checked' : ''}> Gửi cảnh báo qua Telegram</label>
        <div class="muted small">Quy tắc tắt ở trên thì VPS không gửi và không giữ cảnh báo của quy tắc đó. Sự kiện vẫn được ghi lại kể cả khi chưa bật gửi.</div>
        <div class="actions m-end"><button type="submit" class="primary">Lưu</button></div>
      </form></div></details>`;
}

async function loadAlerts() {
  const srv = ctx.cur();   // chụp trước await: trả lời của server cũ đến muộn thì bỏ
  const r = await get('alerts', '&id=' + encodeURIComponent(srv)).catch((e) => ({ ok: false, error: e.message }));
  if (srv !== ctx.cur()) return;
  alertsData = r;
  const box = $('#m-rules');
  if (!r.ok) { box.innerHTML = `<h2>Quy tắc cảnh báo (gửi qua Telegram)</h2><div class="err">${esc(r.error)}</div>`; return; }
  const c = r.config;
  const kindTag = { fire: tag('bad', 'lỗi'), remind: tag('warn', 'vẫn lỗi'), ok: tag('ok', 'ổn') };
  box.innerHTML = `<div class="chart-head"><h2>Quy tắc cảnh báo (gửi qua Telegram)</h2><div>${c.enabled ? tag('ok', 'đang gửi Telegram') : tag('', 'chưa bật gửi')}</div></div>
    ${c.enabled ? '' : '<div class="banner">Chưa bật gửi Telegram: quy tắc bên dưới chỉ ghi sự kiện. Điền token, chat ID và bật gửi trong "Ngưỡng và Telegram".</div>'}
    ${r.tg_error ? `<div class="banner">Gửi Telegram lỗi: ${esc(r.tg_error)} (sẽ thử lại mỗi phút)</div>` : ''}
    ${r.alert_error ? `<div class="banner">Lỗi khi xét cảnh báo: <span class="mono">${esc(r.alert_error)}</span></div>` : ''}
    <h3 class="invh">Đang có vấn đề</h3>
    ${r.active.length ? `<ul class="plain">${r.active.map((a) => `<li>${tag('bad', 'lỗi')} ${esc(a.text)} <span class="muted small">từ ${new Date(a.since * 1000).toLocaleString('vi-VN')}</span></li>`).join('')}</ul>` : `<div>${tag('ok', 'Không có')}</div>`}
    <h3 class="invh">Quy tắc</h3>
    ${rulesCard(c, ctx.status?.() ?? null, srv)}
    <h3 class="invh">Gần đây</h3>
    ${r.log.length ? `<div class="scroll m-log-scroll"><table>${r.log.map((l) => `<tr><td class="small nowrap">${new Date(l.t * 1000).toLocaleString('vi-VN')}</td><td>${kindTag[l.kind] || ''}</td><td class="small">${esc(l.text)}</td></tr>`).join('')}</table></div>` : '<div class="muted">Chưa có sự kiện.</div>'}`;
}

/** Đồng bộ các công tắc với cấu hình agent vừa trả về (không vẽ lại thẻ, để bàn phím không mất tiêu điểm). */
function syncSwitches(config) {
  document.querySelectorAll('#m-rules input[data-rule]').forEach((i) => { if (!i.disabled) i.checked = config?.rules?.[i.dataset.rule] !== false; });
}

/** Bật / tắt một quy tắc trên server `srv` (chụp từ data-srv lúc bấm, trước mọi await). Trả { ok, … }; chỗ gọi tự đưa công tắc về như cũ khi lỗi. */
export async function onRuleToggle({ rule, srv }, on) {
  const r = await post('alert-config', { id: srv, config: { rules: { [rule]: on } } });
  if (!r.ok) { toastResult(r); return r; }
  toast(`Đã ${on ? 'bật' : 'tắt'} quy tắc "${RULE_NAME[rule] || rule}"`, 'ok');
  if (srv === ctx.cur()) {   // trạng thái hiển thị lấy lại từ agent sau khi lưu, chỉ khi server đó vẫn đang chọn
    const a = await get('alerts', '&id=' + encodeURIComponent(srv)).catch(() => null);
    if (a?.ok && srv === ctx.cur()) { alertsData = a; syncSwitches(a.config); }
  }
  return r;
}
/** Sự kiện change của một công tắc: khoá trong lúc lưu, lỗi thì trả về trạng thái trước khi bấm. */
export async function onRuleChange(input) {
  const prev = !input.checked;
  input.disabled = true;
  const r = await onRuleToggle(input.dataset, input.checked);
  input.disabled = false;
  if (!r.ok) input.checked = prev;
  return r;
}
/** "Gửi thử tin nhắn" tới server của nút (chụp từ data-srv). */
export async function sendTest(srv) {
  const r = await post('alert-test', { id: srv });
  toastResult(r);
  if (srv === ctx.cur()) loadAlerts();
  return r;
}
async function onAlertSubmit(e) {
  const form = e.target.closest?.('#alertForm');
  if (!form) return;
  e.preventDefault();
  const srv = form.dataset.srv || ctx.cur();
  const f = new FormData(form);
  const body = { enabled: f.get('enabled') === 'on', chat_id: f.get('chat_id').trim() };
  if (f.get('telegram_token').trim()) body.telegram_token = f.get('telegram_token').trim();
  for (const k of ['ram_avail_pct', 'swap_pct', 'disk_pct', 'cpu_pct', 'down_minutes', 'ssl_days', 'remind_hours']) body[k] = +f.get(k);
  const r = await post('alert-config', { id: srv, config: body });
  toastResult(r);
  if (r.ok && srv === ctx.cur()) loadAlerts();
}

/* ---------- tải + vẽ ---------- */
const ALL_CHARTS = [...MAIN_CHARTS, ...CHARTS];
let metricsSeq = 0;
async function loadMetrics() {
  const srv = ctx.cur(), my = ++metricsSeq;   // trả lời của server cũ / khoảng cũ đến muộn thì bỏ
  let h;
  try {
    h = await get('metrics', `&id=${encodeURIComponent(srv)}&range=${range}`);
  } catch (e) { h = { ok: false, error: e.message }; }
  if (my !== metricsSeq || srv !== ctx.cur()) return;
  hist = h;
  if (hist.ok) {
    order.apps = Object.keys(hist.last?.app || {}).sort();
    order.svc = Object.keys(hist.last?.svc || {}).map((u) => u.replace(/\.service$/, ''));
    ALL_CHARTS.forEach(drawChart);
  } else {
    ALL_CHARTS.forEach((d) => { const b = $('#mc-' + d.id + ' .plot'); if (b) b.innerHTML = `<div class="empty err">${esc(hist.error)}</div>`; });
  }
  renderServices();
  renderApps1h();
}

const chartFig = (d) => `<figure class="chart" id="mc-${d.id}"><figcaption class="chart-head chart-cap"><span>${esc(d.title)}</span>
  <button type="button" class="sm linkbtn" data-table="${d.id}">Bảng</button></figcaption>${d.legend ? '<ul class="legend" aria-label="Chú thích màu"></ul>' : ''}<div class="plot"></div></figure>`;

const rangeButtons = () => `<div class="segs" id="m-ranges" role="group" aria-label="Khoảng thời gian">
  ${RANGES.map((r) => `<button type="button" class="seg${r === range ? ' on' : ''}" data-range="${r}" aria-pressed="${r === range}">${RANGE_LABEL[r]}</button>`).join('')}</div>`;

function resizeAll() {
  Object.entries(plots).forEach(([id, p]) => {
    const w = $('#mc-' + id + ' .plot').clientWidth;
    if (w > 0 && Math.abs(w - p.u.width) > 4) p.u.setSize({ width: w, height: 190 });
  });
}

export function loadMonitor() {
  const box = $('#m-charts');
  if (!box.dataset.ready) {
    box.dataset.ready = '1';
    box.innerHTML = `<div class="charts">${MAIN_CHARTS.map(chartFig).join('')}</div>
      <details class="sec more-charts" id="m-more"><summary>${icon('chevron-down', 'sec-chev')}<span class="sec-t">Biểu đồ khác</span>
        <span class="muted small">RAM và swap, app, dịch vụ, mạng</span></summary><div class="sec-b"><div class="charts">${CHARTS.map(chartFig).join('')}</div></div></details>`;
    new ResizeObserver(resizeAll).observe(box);
    $('#m-more').addEventListener('toggle', resizeAll);   // biểu đồ vẽ lúc đang gập có bề rộng 0, mở ra thì chỉnh lại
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
  metricsSeq++;
  ['#m-services', '#m-apps1h', '#m-rules'].forEach((q) => { const b = $(q); if (b) b.innerHTML = '<div class="muted">đang tải…</div>'; });
}

export function initMonitor(c) {
  ctx = c;
  document.addEventListener('vps:sub', (e) => {
    if (e.detail.sub !== 'monitor') return;
    $('#page-primary').innerHTML = rangeButtons();   // nút khoảng thời gian nằm ở đầu trang (#page-primary)
    loadMonitor();
    loadAlerts();
  });
  const onRange = (b) => {
    if (b.dataset.range === range) return;
    range = b.dataset.range;
    localStorage.setItem('vps.range', range);
    document.querySelectorAll('#m-ranges .seg').forEach((x) => { const on = x.dataset.range === range; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    loadMetrics();
  };
  $('#page-primary').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-range]');
    if (b) onRange(b);
  });
  const onClick = async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.table) {
      if (hist?.ok) tableView(ALL_CHARTS.find((d) => d.id === b.dataset.table));
    } else if (b.dataset.m === 'install') {
      const srv = ctx.cur();   // chụp trước await ask(): đổi server lúc đang hỏi thì vẫn cài đúng server đã bấm
      if (!(await ask({ title: 'Bật thu số liệu trên VPS?', ok: 'Bật', body: 'Cài timer vpsctl-collect (mỗi phút, ~0,1 giây CPU), thêm định dạng log nginx có thời gian xử lý, cập nhật vhost app.', impact: ['nginx reload (không gián đoạn)'] }))) return;
      const r = await post('job', { id: srv, kind: 'monitor-install', params: [] });
      if (!r.ok) { toastResult(r); return; }
      followJob(r.job, r.title);
    } else if (b.dataset.m === 'test') {
      sendTest(b.dataset.srv || ctx.cur());
    }
  };
  $('[data-pane=monitor]').addEventListener('click', onClick);
  $('#m-rules').addEventListener('change', (e) => { const i = e.target.closest?.('input[data-rule]'); if (i) onRuleChange(i); });
  $('#m-rules').addEventListener('submit', onAlertSubmit);
  const redraw = () => { if (hist?.ok) ALL_CHARTS.forEach(drawChart); };
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw);
  // giao diện ép sáng / tối đổi data-theme: vẽ lại để màu biểu đồ theo kịp
  if (typeof MutationObserver !== 'undefined') new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}
