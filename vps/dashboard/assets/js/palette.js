/* VPS Portal: bảng lệnh Ctrl K (UI-08). Chỉ điều hướng: đổi location.hash, bấm nút Làm mới, đổi giao diện sáng / tối.
 * Không có mục nào gửi request ghi, bắt đầu job hay deploy.
 * Phần thuần hàm (norm, buildItems, filterItems, nextIndex, optionHtml, isOpenKey) chạy được dưới node để test;
 * không đụng localStorage hay DOM khi import. */
import { $, esc } from './core.js';
import { icon } from './icons.js';
import { href } from './router.js';
import { fleetState } from './fleet.js';

const MAX_RESULTS = 30;
const GROUPS = { page: 'Trang', server: 'Server', app: 'App', cmd: 'Lệnh' };
const THEMES = { light: 'Giao diện sáng', dark: 'Giao diện tối', auto: 'Giao diện theo hệ thống' };
const PAGE_ICONS = { overview: 'grid', servers: 'servers', alerts: 'bell', jobs: 'list', apps: 'globe', git: 'git-branch', monitor: 'activity',
  services: 'chip', install: 'box', backup: 'download', security: 'shield-check' };
const GLOBAL = ['overview', 'servers', 'alerts', 'jobs'];
const PER_SERVER = ['apps', 'git', 'monitor', 'services', 'install', 'backup', 'security'];

/** Chuẩn hoá để so khớp không phân biệt hoa thường và dấu tiếng Việt: 'Giám sát' → 'giam sat', 'Đĩa' → 'dia'. */
export function norm(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/\s+/g, ' ').trim();
}

/** Gộp danh sách app đã biết của server đang chọn (sự kiện vps:apps) vào bản ghi fleet, không sửa bản gốc. */
export function mergeApps(fleet, cur, selApps) {
  if (!cur || !selApps || selApps.srv !== cur || !Array.isArray(selApps.apps)) return fleet || {};
  const base = fleet?.[cur] || {};
  const names = new Set((base.apps || []).map((a) => a.name));
  const extra = selApps.apps.filter((a) => a && !names.has(a.name));
  return { ...(fleet || {}), [cur]: { ...base, apps: [...(base.apps || []), ...extra] } };
}

/**
 * Dựng danh sách mục của bảng lệnh: trang toàn bộ, trang của server đang chọn, mọi server, app của mọi server, vài lệnh an toàn.
 * @param {{servers: {id: string, name: string, host?: string}[], cur: string|null, fleet: Object<string, {apps?: {name: string}[]}>,
 *   titles: Object<string, string>, gitHref?: string}} o
 * @returns {{kind: string, group: string, label: string, hay: string, icon: string, href?: string, cmd?: string}[]}
 */
export function buildItems({ servers = [], cur = null, fleet = {}, titles = {}, gitHref = null }) {
  const items = [];
  const add = (kind, label, ic, extra = {}, more = '') => items.push({ kind, group: GROUPS[kind], label, hay: norm(label + ' ' + more), icon: ic, ...extra });
  const title = (p) => (p === 'git' ? 'Git & deploy' : titles[p] || p);
  for (const p of GLOBAL) add('page', title(p), PAGE_ICONS[p], { href: href(p, { srv: cur }) });
  const sel = servers.find((s) => s.id === cur);
  if (sel) {
    for (const p of PER_SERVER) {
      const h = p === 'git' ? gitHref || href('apps', { srv: sel.id }) : href(p, { srv: sel.id });
      add('page', title(p), PAGE_ICONS[p], { href: h }, sel.name);
    }
  }
  for (const s of servers) add('server', s.name, 'servers', { href: href('apps', { srv: s.id }) }, `${s.host || ''} ${s.id}`);
  for (const s of servers) {
    for (const a of fleet?.[s.id]?.apps || []) add('app', a.name, 'globe', { href: href('app', { srv: s.id, app: a.name }), meta: s.name }, s.name);
  }
  add('cmd', 'Làm mới dữ liệu', 'refresh', { cmd: 'reload' });
  add('cmd', 'Thêm server', 'plus', { href: '#add' });
  for (const [v, label] of Object.entries(THEMES)) add('cmd', label, 'info-circle', { cmd: 'theme:' + v });
  return items;
}

/**
 * Lọc và xếp hạng: mọi từ của truy vấn phải có trong nhãn hoặc chữ phụ; nhãn bắt đầu bằng truy vấn xếp trước, rồi từ đầu từ,
 * rồi chứa. Truy vấn rỗng trả danh sách theo thứ tự dựng (trang trước). Tối đa 30 mục.
 */
export function filterItems(items, q) {
  const nq = norm(q);
  if (!nq) return items.slice(0, MAX_RESULTS);
  const tokens = nq.split(' ');
  const out = [];
  items.forEach((it, i) => {
    if (!tokens.every((t) => it.hay.includes(t))) return;
    const label = norm(it.label);
    const score = label.startsWith(nq) ? 0 : label.includes(' ' + nq) ? 1 : label.includes(nq) ? 2 : 3;
    out.push({ it, score, i });
  });
  out.sort((a, b) => a.score - b.score || a.i - b.i);
  return out.slice(0, MAX_RESULTS).map((x) => x.it);
}

/** Chỉ số mục đang chọn sau một phím mũi tên / Home / End, quay vòng; không có mục nào thì -1. */
export function nextIndex(i, n, key) {
  if (n <= 0) return -1;
  if (key === 'ArrowDown') return (i + 1) % n;
  if (key === 'ArrowUp') return (i - 1 + n) % n;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  return i;
}

/** Một dòng kết quả; nhãn và nhóm đi qua esc(), không có href hay lệnh trong HTML (chỉ số i). */
export function optionHtml(it, i, active) {
  return `<li role="option" id="pal-${i}" class="pal-opt${active ? ' on' : ''}" data-i="${i}" aria-selected="${active ? 'true' : 'false'}">`
    + `${icon(it.icon)}<span class="pal-label">${esc(it.label)}</span>`
    + `${it.meta ? `<span class="pal-meta muted small">${esc(it.meta)}</span>` : ''}<span class="pal-group muted small">${esc(it.group)}</span></li>`;
}

/** Ctrl+K hoặc Cmd+K (không kèm Shift / Alt). */
export function isOpenKey(e) {
  return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'k';
}

/* ---------- hộp thoại ---------- */
let dlg = null, input = null, list = null, opener = null;
let items = [], shown = [], active = 0;
let selApps = null;   // { srv, apps } danh sách app mới nhất của server đang chọn

function setActive(i) {
  active = shown.length ? Math.max(0, Math.min(shown.length - 1, i)) : -1;
  list.querySelectorAll('.pal-opt').forEach((li, k) => {
    li.classList.toggle('on', k === active);
    li.setAttribute('aria-selected', k === active ? 'true' : 'false');
  });
  if (active >= 0) {
    input.setAttribute('aria-activedescendant', 'pal-' + active);
    list.querySelector('#pal-' + active)?.scrollIntoView?.({ block: 'nearest' });
  } else input.removeAttribute('aria-activedescendant');
}

function render() {
  shown = filterItems(items, input.value);
  list.innerHTML = shown.length ? shown.map((it, i) => optionHtml(it, i, i === 0)).join('') : '<li class="pal-empty muted" role="presentation">Không có kết quả</li>';
  input.setAttribute('aria-expanded', 'true');
  setActive(0);
}

/** Chạy một mục: đổi hash, bấm Làm mới, hoặc đặt giao diện. Không gửi request ghi nào. */
function run(it) {
  if (!it) return;
  dlg.close();
  if (it.cmd === 'reload') document.querySelector('#reload')?.click();
  else if (it.cmd?.startsWith('theme:')) {
    const v = it.cmd.slice(6);
    if (!(v in THEMES)) return;
    try { localStorage.setItem('dp.theme', v); } catch { /* bỏ qua */ }
    document.documentElement.dataset.theme = v;
  } else if (it.href) location.hash = it.href;
}

function ensureDialog() {
  if (dlg) return dlg;
  dlg = document.createElement('dialog');
  dlg.id = 'palette';
  dlg.className = 'palette';
  dlg.dataset.nobusy = '';
  dlg.setAttribute('aria-label', 'Tìm hoặc chạy lệnh');
  dlg.innerHTML = `<div class="pal-box"><div class="pal-search">${icon('search')}<input type="text" id="palette-input" role="combobox" aria-expanded="true"
    aria-controls="palette-list" aria-autocomplete="list" aria-label="Tìm hoặc chạy lệnh" placeholder="Tìm trang, server, app hoặc lệnh" autocomplete="off" spellcheck="false"></div>
    <ul id="palette-list" role="listbox" aria-label="Kết quả"></ul></div>`;
  document.body.appendChild(dlg);
  input = dlg.querySelector('#palette-input');
  list = dlg.querySelector('#palette-list');
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) { e.preventDefault(); setActive(nextIndex(active, shown.length, e.key)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(shown[active]); }
  });
  list.addEventListener('click', (e) => {
    const li = e.target.closest('.pal-opt');
    if (li) run(shown[Number(li.dataset.i)]);
  });
  list.addEventListener('mousemove', (e) => {
    const li = e.target.closest('.pal-opt');
    if (li && Number(li.dataset.i) !== active) setActive(Number(li.dataset.i));
  });
  // bấm ra ngoài (vào lớp nền của dialog) thì đóng; đóng bằng bất kỳ cách nào cũng trả focus về nơi mở
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => {
    input.setAttribute('aria-expanded', 'false');
    const o = opener;
    opener = null;
    if (o && typeof o.focus === 'function' && document.contains(o)) o.focus();
  });
  return dlg;
}

/** Mở bảng lệnh. ctx: { servers(), cur(), titles, gitHref() }. */
export function openPalette(ctx) {
  const d = ensureDialog();
  if (d.open) return;
  opener = document.activeElement;
  const cur = ctx.cur();
  items = buildItems({ servers: ctx.servers(), cur, fleet: mergeApps(fleetState(), cur, selApps), titles: ctx.titles || {}, gitHref: ctx.gitHref?.() || null });
  input.value = '';
  render();
  d.showModal();
  input.focus();
}

/** Gắn nút #palette-open và phím Ctrl/Cmd+K toàn trang. */
export function initPalette(ctx) {
  document.addEventListener('vps:apps', (e) => { selApps = { srv: ctx.cur(), apps: e.detail }; });
  $('#palette-open')?.addEventListener('click', () => openPalette(ctx));
  document.addEventListener('keydown', (e) => {
    if (!isOpenKey(e)) return;
    e.preventDefault();
    openPalette(ctx);
  });
}
