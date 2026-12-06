/* Dev Portal: trang Tổng quan (ô KPI + sparkline, biểu đồ lịch sử bằng uPlot). */
import uPlot from '../vendor/uPlot.esm.js';
import { $, esc, fmtBytes, get } from './core.js';

const RANGES = ['1h', '6h', '24h', '7d', '30d'];
const RANGE_LABEL = { '1h': '1 giờ', '6h': '6 giờ', '24h': '24 giờ', '7d': '7 ngày', '30d': '30 ngày' };
const VHDX_SLACK_WARN = 20 * 1024 ** 3; // VHDX lớn hơn dữ liệu thật quá mức này thì nên compact
const SPARK = ['cpu.pct', 'mem.used', 'swap.used', 'disk.used', 'vhdx.size', 'mysql.qps', 'win.vmmem'];

const fmtPct = (v) => (v == null ? '–' : v.toFixed(v < 10 ? 1 : 0) + '%');
const fmtRate = (v) => (v == null ? '–' : (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('vi-VN')) + '/s');
const fmtCount = (v) => (v == null ? '–' : (v < 10 && v % 1 ? v.toFixed(1) : Math.round(v).toLocaleString('vi-VN')));
const fmtMs = (v) => (v == null ? '–' : v >= 1000 ? (v / 1000).toFixed(2) + ' s' : Math.round(v) + ' ms');
const FMT = { pct: fmtPct, bytes: fmtBytes, rate: fmtRate, count: fmtCount, ms: fmtMs };
/* giống metricSafe() bên PHP: tên site → phần đuôi của tên số liệu */
const metricSafe = (s) => s.toLowerCase().replace(/[^a-z0-9_@-]/g, '_').slice(0, 64);
/* vạch chia trục byte theo bội 1024 (256 MB, 512 MB, 1 GB…) thay vì thập phân (476.8 MB) */
const BYTE_INCRS = [1, 1024, 1024 ** 2, 1024 ** 3, 1024 ** 4]
  .flatMap((b) => [1, 2, 4, 8, 16, 32, 64, 128, 256, 512].map((k) => k * b))
  .sort((a, b) => a - b);

/* Mỗi biểu đồ một đơn vị, một trục y (không dùng trục kép). */
const CHARTS = [
  { id: 'cpu', title: 'CPU', unit: 'pct', max: 100, metrics: ['cpu.pct'], labels: { 'cpu.pct': 'CPU' } },
  { id: 'mem', title: 'RAM của WSL', unit: 'bytes', metrics: ['mem.used', 'mem.cache', 'swap.used', 'win.vmmem'],
    labels: { 'mem.used': 'Đang dùng', 'mem.cache': 'Cache', 'swap.used': 'Swap', 'win.vmmem': 'VmmemWSL (Task Manager)' } },
  { id: 'svc', title: 'RAM theo dịch vụ', unit: 'bytes', metrics: ['svc.mem.*'], prefix: 'svc.mem.', order: 'svc' },
  { id: 'disk', title: 'Ổ đĩa: dữ liệu trong WSL và file ext4.vhdx', unit: 'bytes', metrics: ['disk.used', 'vhdx.size'],
    labels: { 'disk.used': 'Dữ liệu trong WSL', 'vhdx.size': 'ext4.vhdx trên Windows' } },
  { id: 'mysql', title: 'MySQL: truy vấn mỗi giây', unit: 'rate', metrics: ['mysql.qps'], labels: { 'mysql.qps': 'Truy vấn/giây' } },
  { id: 'req', title: 'nginx: request mỗi phút theo site', unit: 'count', metrics: ['site.req.*'], prefix: 'site.req.', order: 'sites' },
  { id: 'ms', title: 'Thời gian phản hồi của site (health check)', unit: 'ms', metrics: ['site.ms.*'], prefix: 'site.ms.', order: 'sites' },
];

let range = localStorage.getItem('dp.range') || '1h';
if (!RANGES.includes(range)) range = '1h';
let spark = null;          // lịch sử 1 giờ cho sparkline
let hist = null;           // lịch sử theo khoảng đang chọn
let lastLive = null;
/* thứ tự cố định của thực thể → màu đi theo thực thể, không đổi khi một series biến mất */
const order = { svc: [], sites: [] };
let siteStats = null;
const plots = {};          // id → { u, key }
let histTimer = null;

/* ---------- màu lấy từ CSS (đổi theo sáng/tối) ---------- */
function theme() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue(n).trim();
  return {
    series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v('--s' + i)),
    ink: v('--text'), ink2: v('--muted'), grid: v('--grid'), axis: v('--axis'),
  };
}

/* ---------- sparkline: SVG nhỏ, đứt đoạn khi thiếu dữ liệu ---------- */
function sparkSvg(vals, max) {
  const pts = vals || [];
  const nums = pts.filter((x) => x != null);
  if (nums.length < 2) return '<svg class="spark" aria-hidden="true"></svg>';
  const hi = max ?? Math.max(...nums), lo = max != null ? 0 : Math.min(...nums);
  const span = hi - lo || 1;
  const W = 120, H = 28, n = pts.length;
  const segs = [];
  let cur = [];
  pts.forEach((y, i) => {
    if (y == null) { if (cur.length) segs.push(cur); cur = []; return; }
    cur.push(`${(i / (n - 1) * W).toFixed(1)},${(H - 2 - (y - lo) / span * (H - 4)).toFixed(1)}`);
  });
  if (cur.length) segs.push(cur);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    ${segs.map((s) => s.length > 1 ? `<polyline points="${s.join(' ')}"/>` : '').join('')}</svg>`;
}

/* ---------- ô KPI ---------- */
function tile(label, value, sub, trend, status) {
  return `<div class="kpi">
    <div class="kpi-label">${esc(label)}</div>
    <div class="kpi-value">${value}</div>
    <div class="kpi-sub">${sub}${status ? ' ' + status : ''}</div>
    ${trend ?? ''}
  </div>`;
}
const tag = (cls, icon, text) => `<span class="tag ${cls}">${icon} ${esc(text)}</span>`;
const sp = (m, max) => sparkSvg(spark?.series?.[m], max);
const lastOf = (arr) => { for (let i = (arr?.length ?? 0) - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return null; };

function siteTile() {
  const S = siteStats;
  if (!S) return tile('Site', '–', 'đang tải…');
  const n = S.items.length;
  const bad = S.items.filter((i) => i.code != null && (i.code === 0 || i.code >= 500));
  const okN = S.items.filter((i) => i.code != null && i.code > 0 && i.code < 400).length;
  const req = S.items.reduce((a, i) => a + i.req, 0);
  const s5 = S.items.reduce((a, i) => a + i.s5xx, 0);
  if (!S.items.some((i) => i.code != null)) return tile('Site', '–', `${n} site · chưa có health check`);
  return tile('Site', `${okN}/${n}`, `phản hồi tốt${S.nginx_log ? ` · ${fmtCount(req)} request/giờ` : ''}`, '',
    bad.length ? tag('bad', '●', bad.length + ' lỗi') : s5 ? tag('warn', '▲', s5 + ' lỗi 5xx') : '');
}

function renderKpis() {
  const L = lastLive;
  if (!L) return;
  const s = L.system, m = L.metrics || {};
  const memP = s.mem_total ? s.mem_used / s.mem_total * 100 : 0;
  const swapP = s.swap_total ? s.swap_used / s.swap_total * 100 : 0;
  const diskUsed = s.disk_total - s.disk_free;
  const diskP = s.disk_total ? diskUsed / s.disk_total * 100 : 0;
  const lvl = (p, what) => (p >= 90 ? tag('bad', '●', what + ' rất cao') : p >= 75 ? tag('warn', '▲', what + ' cao') : '');

  const vhdx = m['vhdx.alloc'] ?? m['vhdx.size'];
  const slack = vhdx != null ? vhdx - diskUsed : null;

  // dịch vụ đã tắt tự chạy (disabled) mà đang dừng là cố ý: không tính là lỗi
  const svcs = (L.services || []).filter((x) => x.installed && !(x.enabled !== 'enabled' && x.state !== 'active'));
  const off = (L.services || []).filter((x) => x.installed && x.enabled !== 'enabled' && x.state !== 'active');
  const down = svcs.filter((x) => x.state !== 'active');
  const qps = lastOf(spark?.series?.['mysql.qps']);

  $('#kpis').innerHTML = [
    tile('CPU', fmtPct(m['cpu.pct']), `tải ${s.load[0].toFixed(2)} · ${s.cpus} CPU`, sp('cpu.pct', 100)),
    tile('RAM của WSL', fmtBytes(s.mem_used), `/ ${fmtBytes(s.mem_total)} (${Math.round(memP)}%)`, sp('mem.used', s.mem_total), lvl(memP, 'RAM')),
    m['win.vmmem'] != null ? tile('VmmemWSL (Windows)', fmtBytes(m['win.vmmem']),
      `WSL thật sự dùng ${fmtBytes(s.mem_used)}` + (m['win.total'] ? `<div>Windows: ${fmtBytes(m['win.used'])} / ${fmtBytes(m['win.total'])}</div>` : ''),
      sp('win.vmmem', m['win.total'] || null),
      m['win.vmmem'] - s.mem_used > 2 * 1024 ** 3 ? tag('warn', '▲', 'cache giữ RAM') : '') : '',
    tile('Swap', fmtBytes(s.swap_used), s.swap_total ? `/ ${fmtBytes(s.swap_total)} (${Math.round(swapP)}%)` : 'không có swap', sp('swap.used', s.swap_total || null), lvl(swapP, 'swap')),
    tile('Ổ đĩa trong WSL', fmtBytes(diskUsed), `còn trống ${fmtBytes(s.disk_free)}`, sp('disk.used'), lvl(diskP, 'ổ')),
    tile('ext4.vhdx', vhdx != null ? fmtBytes(vhdx) : '–',
      slack != null ? `lớn hơn dữ liệu ${fmtBytes(Math.max(0, slack))}` : 'chưa đo (collector chưa chạy)',
      sp('vhdx.size'), slack != null && slack > VHDX_SLACK_WARN ? tag('warn', '▲', 'nên compact') : ''),
    tile('Dịch vụ', `${svcs.length - down.length}/${svcs.length}`, (down.length ? 'đang dừng: ' + down.map((x) => esc(x.label)).join(', ') : 'tất cả đang chạy')
        + (off.length ? `<div>đã tắt: ${off.map((x) => esc(x.label)).join(', ')}</div>` : ''),
      '', down.length ? tag('bad', '●', down.length + ' dừng') : tag('ok', '✓', 'ổn')),
    siteTile(),
    tile('MySQL', L.mysql.ok ? fmtRate(qps) : '–', L.mysql.ok ? `truy vấn · ${L.mysql.connections}/${L.mysql.max_conn} kết nối` : 'không kết nối được',
      sp('mysql.qps'), L.mysql.ok ? '' : tag('bad', '●', 'lỗi')),
  ].join('');

  const age = L.collector ? L.time - L.collector : null;
  const note = $('#collector-note');
  note.hidden = age != null && age < 180;
  note.innerHTML = age == null
    ? '<b>Chưa có dữ liệu lịch sử.</b> Collector chưa chạy. Cài timer bằng: <span class="mono">sudo bash install.sh</span> (hoặc chạy thử: <span class="mono">php collector.php -v</span>)'
    : `<b>Collector đã ngừng ghi</b> từ ${Math.round(age / 60)} phút trước. Kiểm tra: <span class="mono">systemctl status devportal-collector.timer</span>`;
}

/* ---------- Site: trạng thái, lưu lượng, lỗi, queue ---------- */
function httpTag(i) {
  if (i.code == null) return '<span class="tag">chưa đo</span>';
  if (i.code === 0) return tag('bad', '●', 'không phản hồi');
  if (i.code >= 500) return tag('bad', '●', String(i.code));
  if (i.code >= 400) return tag('warn', '▲', String(i.code));
  return tag('ok', '✓', String(i.code));
}
const KIND = { 'queue:work': 'queue', 'queue:listen': 'queue (listen)', horizon: 'Horizon', 'schedule:work': 'schedule', 'reverb:start': 'Reverb', 'octane:start': 'Octane', 'pulse:check': 'Pulse' };
function workersCell(i) {
  if (!i.workers.length) {
    const q = i.queue && i.queue !== 'sync' ? tag('warn', '▲', `không có worker (QUEUE=${i.queue})`) : '<span class="muted">không có</span>';
    return q;
  }
  const cnt = {};
  i.workers.forEach((w) => { const k = KIND[w.kind] || w.kind; cnt[k] = (cnt[k] || 0) + 1; });
  return Object.entries(cnt).map(([k, n]) => tag('ok', '✓', n > 1 ? `${k} ×${n}` : k)).join('');
}

function renderSites() {
  const box = $('#c-sitemon');
  if (!box) return;
  const S = siteStats;
  if (!S) { box.innerHTML = '<h2>Site</h2><div class="err">Không tải được trạng thái site.</div>'; return; }
  const cert = S.cert.ok
    ? (S.cert.days < 30 ? tag('warn', '▲', `chứng chỉ *.${window.DP_TLD} còn ${S.cert.days} ngày`) : `<span class="muted">chứng chỉ mkcert còn ${S.cert.days} ngày</span>`)
    : tag('warn', '▲', 'không đọc được chứng chỉ ' + S.cert.path);
  const note = S.nginx_log ? '' : `<div class="banner" style="margin-bottom:10px">Chưa có log nginx theo site nên cột Request/5xx trống. Bật bằng: <span class="mono">sudo bash install.sh</span></div>`;
  box.innerHTML = `<div class="chart-head"><h2>Site</h2><div>${cert}</div></div>${note}<div class="scroll"><table>
    <tr><th>Site</th><th>Trạng thái</th><th class="num">Phản hồi</th><th class="num">Request (1 giờ)</th><th class="num">5xx (1 giờ)</th>
      <th class="num">Lỗi log (1 giờ)</th><th class="num">failed_jobs</th><th>Worker nền</th></tr>
    ${S.items.map((i) => `<tr>
      <td><a href="https://${esc(i.name)}.${window.DP_TLD}" target="_blank" rel="noopener">${esc(i.name)}</a></td>
      <td>${httpTag(i)}</td>
      <td class="num">${fmtMs(i.ms)}</td>
      <td class="num">${S.nginx_log ? fmtCount(i.req) : '–'}</td>
      <td class="num">${!S.nginx_log ? '–' : i.s5xx ? tag('bad', '●', String(i.s5xx)) : '0'}</td>
      <td class="num">${i.errors ? `<button class="tag warn" data-sitelog="${esc(i.name)}">▲ ${i.errors}</button>` : '0'}</td>
      <td class="num">${i.failed == null ? '<span class="muted">–</span>' : i.failed ? tag('warn', '▲', String(i.failed)) : '0'}</td>
      <td>${workersCell(i)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">chưa có site nào</td></tr>'}
    </table></div>`;
  // cột "Giám sát" ở tab Site
  S.items.forEach((i) => {
    const c = document.querySelector(`[data-mon="${CSS.escape(i.name)}"]`);
    if (c) c.innerHTML = `${httpTag(i)} <span class="muted">${fmtMs(i.ms)}</span>`;
  });
}

/* ---------- biểu đồ ---------- */
function seriesFor(def) {
  if (!hist?.series) return [];
  const names = Object.keys(hist.series).filter((n) => def.prefix ? n.startsWith(def.prefix) : def.metrics.includes(n));
  if (def.prefix) {
    // màu theo thứ tự thực thể cố định (dịch vụ: nginx, php-fpm…, mysql, redis; site: theo tên), không theo thứ hạng
    const list = order[def.order] || [];
    const rank = (n) => { const i = list.indexOf(n.slice(def.prefix.length)); return i < 0 ? 99 : i; };
    names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    return names.slice(0, 8);
  }
  return def.metrics.filter((n) => names.includes(n));
}

function colorFor(def, name, idx) {
  if (!def.prefix) return idx;
  const i = (order[def.order] || []).indexOf(name.slice(def.prefix.length));
  return i >= 0 && i < 8 ? i : Math.min(idx, 7);
}

/* nhãn trục thời gian: 24 giờ, thêm ngày khi xem nhiều ngày */
function fmtTick(ts) {
  const d = new Date(ts * 1000);
  const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const dm = `${d.getDate()}/${d.getMonth() + 1}`;
  if (range === '7d' || range === '30d') return d.getHours() === 0 && d.getMinutes() === 0 ? dm : `${dm} ${hm}`;
  return hm;
}

function drawChart(def) {
  const box = $('#ch-' + def.id + ' .plot');
  const names = seriesFor(def);
  const hasData = names.some((n) => hist.series[n].some((v) => v != null));
  const key = names.join('|') + '#' + range + '#' + document.documentElement.dataset.scheme;
  const p = plots[def.id];
  if (!hasData) {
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
  const axis = {
    stroke: t.ink2, font: '12px system-ui, sans-serif',
    grid: { stroke: t.grid, width: 1 }, ticks: { stroke: t.axis, width: 1, size: 4 },
  };
  const u = new uPlot({
    width: Math.max(260, box.clientWidth),
    height: 190,
    padding: [8, 20, 0, 0],
    cursor: { points: { size: 8 }, drag: { x: true, y: false } },
    scales: { y: { range: (_u, _min, max) => [0, def.max ?? (max > 0 ? max * 1.12 : 1)] } },
    axes: [
      { ...axis, values: (_u, vals) => vals.map(fmtTick) },
      { ...axis, size: 80, values: (_u, vals) => vals.map((v) => fmt(v)), ...(def.unit === 'bytes' ? { incrs: BYTE_INCRS } : {}) },
    ],
    legend: { live: true },
    series: [
      { label: 'Lúc', value: (_u, ts) => (ts == null ? '' : new Date(ts * 1000).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })) },
      ...names.map((n, i) => ({
        label: def.labels?.[n] ?? n.slice(def.prefix?.length ?? 0),
        stroke: t.series[colorFor(def, n, i)],
        width: 2,
        // không cài points.show: uPlot tự hiện điểm khi dữ liệu thưa (mẫu rời giữa các khoảng trống)
        points: { size: 6 },
        // rời chuột khỏi biểu đồ: chú thích hiện giá trị mới nhất
        value: (uu, v, si, idx) => fmt(idx == null ? lastOf(uu.data[si]) : v),
      })),
    ],
  }, data, box);
  plots[def.id] = { u, key };
}

function drawCharts() {
  if (!hist) return;
  if (!hist.ok) {
    CHARTS.forEach((d) => { $('#ch-' + d.id + ' .plot').innerHTML = `<div class="empty err">${esc(hist.error)}</div>`; });
    return;
  }
  CHARTS.forEach(drawChart);
}

/* ---------- tải dữ liệu ---------- */
async function loadHistory() {
  const all = [...new Set(CHARTS.flatMap((d) => d.metrics))];
  try {
    const q = (ms, r) => get('history', '&m=' + encodeURIComponent(ms.join(',')) + '&range=' + r);
    if (range === '1h') {
      hist = await q([...new Set([...all, ...SPARK])], '1h');
      spark = hist;
    } else {
      [hist, spark] = await Promise.all([q(all, range), q(SPARK, '1h')]);
    }
  } catch (e) {
    hist = { ok: false, error: 'Không tải được lịch sử: ' + e.message };
  }
  try {
    siteStats = await get('sitestats');
    order.sites = siteStats.items.map((i) => metricSafe(i.name));
  } catch (e) { siteStats = null; }
  drawCharts();
  renderKpis();
  renderSites();
}

function scheduleHistory() {
  clearInterval(histTimer);
  if (!document.hidden) histTimer = setInterval(loadHistory, 60000);
}

/* ---------- API cho app.js ---------- */
export function renderDashboard(live) {
  lastLive = live;
  order.svc = (live.services || []).map((s) => s.unit);
  renderKpis();
}

export function initDashboard() {
  $('#ranges').innerHTML = RANGES.map((r) => `<button type="button" class="seg${r === range ? ' on' : ''}" data-range="${r}" aria-pressed="${r === range}">${RANGE_LABEL[r]}</button>`).join('');
  $('#ranges').addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b || b.dataset.range === range) return;
    range = b.dataset.range;
    localStorage.setItem('dp.range', range);
    document.querySelectorAll('#ranges .seg').forEach((x) => { const on = x.dataset.range === range; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    loadHistory();
  });

  // co giãn theo khung
  const ro = new ResizeObserver(() => {
    Object.entries(plots).forEach(([id, p]) => {
      const w = $('#ch-' + id + ' .plot').clientWidth;
      if (w > 0 && Math.abs(w - p.u.width) > 4) p.u.setSize({ width: w, height: 190 });
    });
  });
  CHARTS.forEach((d) => ro.observe($('#ch-' + d.id)));

  // đổi sáng/tối: vẽ lại với màu mới
  // settings.js đặt data-scheme (theo hệ thống hoặc chọn tay) rồi phát sự kiện dp-theme
  document.addEventListener('dp-theme', drawCharts);

  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadHistory(); scheduleHistory(); });
  loadHistory();
  scheduleHistory();
}

/* tab Site vẽ lại bảng thì gọi để điền lại cột "Giám sát" */
export function refreshSiteMon() { renderSites(); }
