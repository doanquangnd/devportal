/* VPS Portal: trang Website & app (UI-05, MON-01 phía dashboard) — RAM theo thành phần, bộ lọc, bảng app theo đặc tả và
 * các site nginx chưa ai quản lý ("Nhận quản lý"). Phần tính toán là hàm thuần; phần vẽ chỉ ghi innerHTML.
 * Không import apps.js (apps.js import module này): appState, editApp, href, status, cur đến qua đối số ctx của renderSites. */
import { $, ago, esc, fmtBytes, get, tag } from './core.js';
import { visibleTypes } from './agent.js';
import { icon } from './icons.js';

const SSL_WARN_DAYS = 14;      // dưới ngưỡng này ô SSL chuyển cam (trùng ngưỡng mặc định của cảnh báo SSL trên agent)
const INV_TTL = 60 * 1000;     // kiểm kê (ssh + nginx -T) khá nặng: dùng lại kết quả trong 1 phút

/* ---------- RAM theo thành phần ---------- */
const approxHas = (ram, test) => (ram.approx || []).some(test);

/**
 * Các đoạn của thanh RAM từ payload status. Trả { segments, header, fallback, empty }.
 *  - agent 0.10.0 (status.ram): Hệ thống, MySQL, nginx + PHP-FPM, từng app, Dịch vụ khác, Cache hệ điều hành; đoạn bằng 0 bị bỏ
 *  - agent 0.9.0 (không có ram): Đã dùng / Cache hệ điều hành / Còn trống từ status.mem, fallback = true
 * Mỗi đoạn: { key, label, bytes, pct (% của tổng), approx, cls }.
 */
export function ramSegments(st) {
  const ram = st?.ram;   // chỉ agent 0.10.0 (feature 'ram') mới có; thiếu thì lùi về status.mem
  let rows, total, header, fallback = false;
  if (ram && ram.total > 0) {
    total = ram.total;
    header = { used: ram.used, available: ram.available, total };
    const isApprox = (re) => approxHas(ram, (u) => re.test(u));
    const apps = Object.entries(ram.apps || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    rows = [
      ['system', 'Hệ thống', ram.system, false],
      ['mysql', 'MySQL', ram.mysql, isApprox(/^(mysql|mariadb)\.service$/)],
      ['web', 'nginx + PHP-FPM', (ram.nginx || 0) + (ram.phpfpm || 0), isApprox(/^nginx\.service$|^php[\d.]*-fpm\.service$/)],
      ...apps.map(([n, v]) => ['app:' + n, n, v, isApprox(new RegExp('^app-' + n.replace(/[^\w-]/g, '\\$&') + '\\.slice$'))]),
      ['other', 'Dịch vụ khác', ram.other, isApprox(/\.service$/) && !isApprox(/^(mysql|mariadb|nginx)\.service$|^php[\d.]*-fpm\.service$/)],
      ['cache', 'Cache hệ điều hành', ram.cache, false],
    ];
  } else if (st?.mem?.total > 0) {
    const m = st.mem;
    total = m.total;
    header = { used: m.used, available: m.available, total };
    fallback = true;
    rows = [['used', 'Đã dùng', m.used, false], ['cache', 'Cache hệ điều hành', m.cached || 0, false],
      ['free', 'Còn trống', Math.max(0, m.total - m.used - (m.cached || 0)), false]];
  } else {
    return { segments: [], header: null, fallback: false, empty: true };
  }
  const live = rows.filter((r) => r[2] > 0);
  let sum = live.reduce((n, r) => n + r[2] / total * 100, 0);
  const k = sum > 100 ? 100 / sum : 1;         // đo lệch vài byte giữa các nguồn: không để thanh tràn
  let i = 0;
  const segments = live.map(([key, label, bytes, approx]) => ({
    key, label, bytes, approx, pct: Math.round(bytes / total * 100 * k * 100) / 100,
    cls: key === 'cache' ? 'seg-cache' : key === 'free' ? 'seg-free' : 'seg-' + ((i++ % 8) + 1),
  }));
  return { segments, header, fallback, empty: false };
}

/** Thanh chồng bằng SVG: x và width là phần trăm ở thuộc tính (không dùng style). */
export function stackSvg(segments) {
  let x = 0;
  const rects = segments.map((s) => {
    const r = `<rect class="seg ${esc(s.cls)}" x="${x}" y="0" width="${s.pct}" height="12"></rect>`;
    x = Math.round((x + s.pct) * 100) / 100;
    return r;
  }).join('');
  const label = 'RAM theo thành phần: ' + segments.map((s) => `${s.label} ${fmtBytes(s.bytes)}`).join(', ');
  return `<svg class="ram-bar" viewBox="0 0 100 12" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">${rects}</svg>`;
}

const HINT_OLD = 'Agent 0.9.0 chưa tách RAM theo thành phần. Cập nhật agent để xem chi tiết.';

/** Thẻ RAM: tiêu đề "đã dùng / còn trống", thanh chồng và chú giải. */
export function ramCard(st) {
  const r = ramSegments(st);
  if (r.empty) return '<div class="chart-head"><h2>RAM của server</h2></div><div class="muted">đang tải số liệu RAM…</div>';
  const head = `<span class="ram-sum">đã dùng <b class="mono">${esc(fmtBytes(r.header.used))}</b> · còn trống <b class="mono">${esc(fmtBytes(r.header.available))}</b>`
    + ` <span class="muted">/ ${esc(fmtBytes(r.header.total))}</span></span>`;
  const legend = `<ul class="ram-legend">${r.segments.map((s) => `<li><span class="sw ${esc(s.cls)}" aria-hidden="true"></span>`
    + `<span class="ram-l">${esc(s.label)}</span><span class="mono ram-v">${s.approx ? '≈ ' : ''}${esc(fmtBytes(s.bytes))}</span></li>`).join('')}</ul>`;
  return `<div class="chart-head"><h2>RAM của server</h2>${head}</div>${stackSvg(r.segments)}${legend}`
    + (r.fallback ? `<p class="note">${esc(HINT_OLD)}</p>` : '');
}

/* ---------- bộ lọc ---------- */
/** Nút lọc theo loại: Tất cả, các loại agent báo, Chưa quản lý. Không bịa loại mà agent không báo. */
export function typeFilters(st) {
  const names = { static: 'Tĩnh', python: 'Python' };
  return [{ key: 'all', label: 'Tất cả' }, ...visibleTypes(st, ['static', 'python']).map((k) => ({ key: k, label: names[k] })),
    { key: 'unmanaged', label: 'Chưa quản lý' }];
}

const TYPE_LABEL = (t) => String(t || '').split('+').map((x) => ({ static: 'Tĩnh', python: 'Python' }[x] || x)).filter(Boolean).join(' + ') || 'App';

/** Lọc danh sách app theo { type, q }: type 'static' / 'python' khớp cả app static+python; q khớp tên hoặc domain, không phân biệt hoa thường. */
export function filterApps(apps, filter = {}) {
  const type = filter.type || 'all';
  const q = String(filter.q || '').trim().toLowerCase();
  if (type === 'unmanaged') return [];
  return (apps || []).filter((a) => (type === 'all' || String(a.type || '').split('+').includes(type))
    && (!q || String(a.name).toLowerCase().includes(q) || String(a.domain || '').toLowerCase().includes(q)));
}

/* ---------- bảng app ---------- */
function sslCell(a) {
  if (!a.ssl) return tag('warn', 'chưa SSL');
  if (a.ssl_days == null) return tag('ok', 'có SSL');
  if (a.ssl_days < 0) return tag('bad', 'đã hết hạn');
  return a.ssl_days < SSL_WARN_DAYS ? tag('warn', `còn ${a.ssl_days} ngày`) : tag('ok', `còn ${a.ssl_days} ngày`);
}

/** Một dòng của bảng. deps = { href(sub, tên), appState(a) }. */
export function appRow(a, deps) {
  const [lvl, label] = deps.appState ? deps.appState(a) : ['unk', 'không rõ'];
  const name = esc(a.name);
  const py = String(a.type || '').includes('python');
  const url = `${a.ssl ? 'https' : 'http'}://${esc(a.domain)}/`;
  const power = py && a.active ? (a.state === 'active'
    ? `<button type="button" data-a="stop" data-app="${name}">Tắt tiến trình</button>`
    : `<button type="button" data-a="start" data-app="${name}">Bật tiến trình</button>`) : '';   // D-04: không vẽ công tắc, chỉ nút trong menu
  return `<tr><td><a class="row-title" href="${esc(deps.href('app', a.name))}">${name}</a>
      <div class="small"><a href="${url}" target="_blank" rel="noopener">${esc(a.domain)}</a></div></td>
    <td class="small">${esc(TYPE_LABEL(a.type))}</td>
    <td>${tag(lvl, label)}${+a.restarts ? ' ' + tag('warn', a.restarts + ' lần tự chạy lại') : ''}</td>
    <td class="num small">${a.memory ? esc(fmtBytes(a.memory)) : '–'}</td>
    <td>${sslCell(a)}</td>
    <td class="small">${a.release?.sha ? `<span class="mono">${esc(String(a.release.sha).slice(0, 7))}</span>` : '<span class="muted">chưa có</span>'}</td>
    <td><div class="actions nowrap"><button type="button" class="sm primary" data-a="deploy" data-app="${name}">Deploy</button>
      <details class="menu rowmenu"><summary class="btn sm icon" aria-label="Thao tác khác với ${name}">${icon('more-horizontal')}</summary>
        <div class="menu-pop narrow"><div class="menu-actions"><a class="btn sm" href="${url}" target="_blank" rel="noopener">Mở site</a>
          <button type="button" data-a="logs" data-app="${name}">Log</button>${power}</div></div></details></div></td></tr>`;
}

/** Các dòng <tr> của bảng sau khi lọc. */
export function appRows(apps, filter, deps) {
  return filterApps(apps, filter).map((a) => appRow(a, deps)).join('');
}

const TABLE_HEAD = '<tr><th>App · domain</th><th>Loại</th><th>Trạng thái</th><th class="num">RAM</th><th>SSL</th><th>Release</th><th>Thao tác</th></tr>';

/* ---------- site chưa quản lý ---------- */
const siteKind = (s) => (s.proxy_pass?.length ? 'proxy' : s.fastcgi_pass?.length ? 'php' : s.root ? 'static' : 'other');
const KIND_LABEL = { proxy: 'Proxy', php: 'PHP', static: 'Tĩnh', other: 'Khác' };

/** Site nginx đang bật mà không app nào quản lý (domain hoặc alias của app trùng một server_name thì coi là đã quản lý). */
export function unmanagedSites(inventory, apps) {
  const sites = inventory?.nginx?.sites ?? inventory?.sites ?? [];
  const owned = new Set();
  for (const a of apps || []) for (const d of [a.domain, ...(a.aliases || [])]) if (d) owned.add(String(d).toLowerCase());
  const seen = new Set();
  const out = [];
  for (const s of sites) {
    const names = (s.server_name || []).filter((n) => n && n !== '_');
    if (!s.enabled || !names.length || seen.has(s.file)) continue;
    if (names.some((n) => owned.has(n.toLowerCase()))) continue;
    seen.add(s.file);
    out.push({ domain: names[0], aliases: names.slice(1), file: s.file, kind: siteKind(s), ssl: !!s.ssl });
  }
  return out;
}

/** Khai báo điền sẵn cho "Nhận quản lý": chỉ domain, alias và adopt.vhost (editApp ghép vào mẫu app mới). */
export function adoptPrefill(site) {
  return { domain: site.domain, aliases: [...(site.aliases || [])], adopt: { vhost: site.file } };
}

/** Khối "Chưa quản lý" (nền xám). note: câu trạng thái kiểm kê (đang kiểm kê, lỗi, kết quả lưu…). */
export function unmanagedBlock(sites, note = '') {
  const body = sites.length ? `<ul class="um-list">${sites.map((s) => `<li class="um-row">
      <div class="um-main"><div class="row-title">${esc(s.domain)}</div>${s.aliases.length ? `<div class="muted small">${s.aliases.map(esc).join(', ')}</div>` : ''}
        <div class="mono small muted">${esc(s.file)}</div></div>
      <div class="um-meta"><span class="tag">${esc(KIND_LABEL[s.kind] || s.kind)}</span>${s.ssl ? tag('ok', 'có SSL') : tag('warn', 'chưa SSL')}</div>
      <button type="button" class="sm" data-adopt="1" data-file="${esc(s.file)}" data-domain="${esc(s.domain)}" data-aliases="${esc(s.aliases.join(' '))}">Nhận quản lý</button></li>`).join('')}</ul>`
    : '';
  return `<div class="unmanaged"><div class="chart-head"><h3>Site chưa quản lý</h3></div>
    <p class="small muted">nginx đang phục vụ các site này nhưng chưa có app nào khai báo. Nhận quản lý chỉ ghi khai báo; vhost và service đang chạy giữ nguyên cho tới lần deploy đầu tiên.</p>
    ${body}${note ? `<div class="small muted um-note">${esc(note)}</div>` : ''}</div>`;
}

/* ---------- vẽ ---------- */
let cx = null;                    // { box, apps, ctx, st } của lần vẽ hiện tại
let filter = { type: 'all', q: '' };
let inv = null;                   // { srv, at, p } kết quả kiểm kê gần nhất của server
let wired = null;

const serverName = () => document.querySelector('#srv-switch-btn .srv-name')?.textContent || 'server';

/** Nút ở đầu trang: gọi ngay khi vào trang để vẫn có nút "Tạo app" dù danh sách app chưa tải được. */
export function siteHeader(ctx) {
  const prim = $('#page-primary');
  prim.innerHTML = '<button type="button" data-sites="adopt">Nhận app đang chạy</button>'
    + `<button type="button" class="primary" data-sites="new">${icon('plus')}<span>Tạo app</span></button>`;
  if (wired !== prim) {
    wired = prim;
    prim.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-sites]');
      if (!b || !cx) return;
      await cx.ctx.editApp(null);
      if (b.dataset.sites === 'adopt') $('#scan-unit')?.focus();
    });
  }
}

const q = (sel) => cx.box.querySelector(sel);

function paintList() {
  if (!cx) return;
  const { apps, ctx } = cx;
  const rows = appRows(apps, filter, { href: ctx.href, appState: ctx.appState });
  q('#sites-list').innerHTML = filter.type === 'unmanaged' ? '' : apps.length
    ? (rows ? `<div class="scroll"><table>${TABLE_HEAD}${rows}</table></div>` : '<div class="muted sites-none">Không có app nào khớp bộ lọc.</div>')
    : '<div class="empty-state"><b>Chưa có app</b><div class="muted">Khai báo app (repo, domain, cách chạy) rồi deploy từ git. Có thể tạo từ một unit systemd đang chạy.</div><button type="button" class="primary" data-a="new">Tạo app</button></div>';
  paintUnmanaged();
}

function paintFilters() {
  if (!cx) return;
  const list = typeFilters(cx.ctx.status?.());
  if (!list.some((f) => f.key === filter.type)) filter.type = 'all';
  q('#sites-types').innerHTML = list.map((f) => `<button type="button" class="seg${f.key === filter.type ? ' on' : ''}" data-f="${esc(f.key)}" aria-pressed="${f.key === filter.type}">${esc(f.label)}</button>`).join('');
}

/** Khối "Chưa quản lý": hiện ở "Tất cả" (chỉ khi có site) và ở "Chưa quản lý" (luôn, kèm câu trạng thái kiểm kê). */
function paintUnmanaged() {
  if (!cx) return;
  const el = q('#sites-um');
  const only = filter.type === 'unmanaged';
  if (!only && filter.type !== 'all') { el.innerHTML = ''; return; }
  if (!inv || inv.srv !== cx.srv || !inv.done) { el.innerHTML = only ? unmanagedBlock([], 'đang kiểm kê…') : ''; return; }
  const sites = inv.data ? unmanagedSites(inv.data, cx.apps) : [];
  let note = '';
  if (inv.error) note = `Không kiểm kê được: ${inv.error}` + (inv.data ? `; đang hiện kết quả lưu ${ago(inv.data.time)}.` : '.');
  else if (!sites.length) note = 'Mọi site nginx đang bật đều đã có app quản lý.';
  el.innerHTML = sites.length || only || inv.error ? unmanagedBlock(sites, note) : '';
}

/** Nạp kiểm kê một lần cho mỗi server (dùng lại trong 1 phút). Trả Promise xong khi khối chưa quản lý đã vẽ. */
async function loadInventory(srv) {
  if (!inv || inv.srv !== srv || Date.now() - inv.at > INV_TTL) {
    const rec = { srv, at: Date.now(), done: false, data: null, error: null };
    inv = rec;
    const r = await get('inventory', '&id=' + encodeURIComponent(srv)).catch((e) => ({ ok: false, error: e.message }));
    if (inv !== rec) return;
    if (r.ok) rec.data = r;
    else { rec.error = r.error || 'lỗi'; rec.data = r.cached?.nginx ? r.cached : null; }
    rec.done = true;
  }
  if (cx && cx.srv === srv) paintUnmanaged();
}

function wire(box) {
  if (box.__sitesWired) return;
  box.__sitesWired = true;
  box.addEventListener('input', (e) => {
    if (!e.target.matches?.('#sites-q')) return;
    filter.q = e.target.value;
    paintList();
  });
  box.addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]');
    if (f) { filter.type = f.dataset.f; paintFilters(); paintList(); return; }
    const b = e.target.closest('[data-adopt]');
    if (b && cx) {
      const site = { domain: b.dataset.domain, aliases: (b.dataset.aliases || '').split(' ').filter(Boolean), file: b.dataset.file };
      cx.ctx.editApp(null, adoptPrefill(site));
    }
  });
}

/** Vẽ trang: thẻ RAM, thanh lọc, bảng app, khối chưa quản lý. Trả Promise xong khi kiểm kê đã vẽ (loadApps không cần chờ). */
export function renderSites(box, apps, ctx) {
  const srv = ctx.cur();
  cx = { box, apps, ctx, srv };
  wire(box);
  siteHeader(ctx);
  box.innerHTML = `<section class="sites-ram" id="sites-ram"></section>
    <div class="sites-bar"><label class="sites-search">${icon('search')}<input type="search" id="sites-q" placeholder="Tìm theo tên hoặc domain" aria-label="Tìm app theo tên hoặc domain" value="${esc(filter.q)}" autocomplete="off"></label>
      <div class="segs" role="group" aria-label="Lọc theo loại" id="sites-types"></div>
      <button type="button" class="sm" data-a="reload">Tải lại</button></div>
    <div id="sites-list"></div><div id="sites-um"></div>`;
  paintRam();
  paintFilters();
  paintList();
  const pane = box.closest?.('[data-pane]');
  if (pane && !pane.hidden) $('#page-desc').textContent = `Website và app trên ${serverName()}: RAM, trạng thái, SSL và bản đang chạy.`;
  return loadInventory(srv);
}

/** RAM chưa có (status chưa về): thử lại vài lần, mỗi lần chỉ vẽ lại thẻ RAM. */
function paintRam(tries = 0) {
  if (!cx) return;
  const { box, ctx } = cx;
  const st = ctx.status?.();
  q('#sites-ram').innerHTML = ramCard(st);
  if (!st && tries < 4) setTimeout(() => { if (cx && cx.box === box && cx.srv === ctx.cur()) paintRam(tries + 1); }, 2000);
  else if (st) paintFilters();
}
