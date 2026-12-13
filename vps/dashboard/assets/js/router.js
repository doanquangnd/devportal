/* VPS Portal: bộ định tuyến theo địa chỉ (hash). Thuần hàm: không DOM, không localStorage, không import,
 * nên chạy được dưới node để test. Hai loại trang:
 *   - trang toàn bộ:   #p=overview|servers|alerts|jobs  (có thể kèm &srv=<id> để chọn server)
 *   - trang theo server: #srv=<id>&p=<trang>[&app=<tên>&t=<tab>]
 * Địa chỉ cũ vẫn mở được: #srv=x → Tổng quan (chọn x), #srv=x&p=overview|alerts|jobs → trang toàn bộ, #add → Máy chủ. */

/** Trang xem chung mọi server. */
export const GLOBAL_PAGES = ['overview', 'servers', 'alerts', 'jobs'];
/** Trang của một server đang chọn: apps = Website & app, app = một app cụ thể. */
export const SERVER_PAGES = ['apps', 'app', 'monitor', 'services', 'install', 'backup', 'security'];
/** Mọi trang hợp lệ. */
export const PAGES = [...GLOBAL_PAGES, ...SERVER_PAGES];

/** true nếu `page` là trang theo server (cần một server được chọn). */
export function isServerPage(page) {
  return SERVER_PAGES.includes(page);
}

/**
 * Đọc địa chỉ hash thành { page, srv, app, tab, add }.
 * Trang lạ rơi về 'overview'; `p=app` thiếu tên app thành 'apps'; `#add` thành trang 'servers' với add = true.
 * @param {string} hash chuỗi dạng location.hash (có hoặc không có dấu #)
 */
export function parseHash(hash) {
  const h = String(hash ?? '').replace(/^#/, '');
  if (h === 'add') return { page: 'servers', srv: null, app: null, tab: null, add: true };
  const q = new URLSearchParams(h);
  const srv = q.get('srv') || null;
  let page = q.get('p') || 'overview';
  if (!PAGES.includes(page)) page = 'overview';
  const app = q.get('app') || null;
  if (page === 'app' && !app) page = 'apps';
  return { page, srv, app: page === 'app' ? app : null, tab: page === 'app' ? q.get('t') || null : null, add: false };
}

/**
 * Dựng địa chỉ hash của một trang. Trang toàn bộ: `#p=<trang>` (thêm `&srv=<id>` nếu truyền srv để nhớ server đang chọn).
 * Trang theo server: `#srv=<id>&p=<trang>` rồi `&app=`, `&t=`. Giá trị được mã hoá bằng URLSearchParams.
 * @param {string} page tên trang; trang lạ thành 'overview'
 * @param {{srv?: string|null, app?: string|null, tab?: string|null}} [o]
 */
export function href(page, { srv = null, app = null, tab = null } = {}) {
  const p = PAGES.includes(page) ? page : 'overview';
  const q = new URLSearchParams();
  if (!isServerPage(p)) {
    q.set('p', p);
    if (srv) q.set('srv', srv);
    return '#' + q.toString();
  }
  if (srv) q.set('srv', srv);
  q.set('p', p);
  if (p === 'app' && app) {
    q.set('app', app);
    if (tab) q.set('t', tab);
  }
  return '#' + q.toString();
}

/**
 * Liên kết "Git & deploy" (D-05): app đã xem gần nhất của server nếu còn, không thì app duy nhất, không thì Website & app.
 * @param {string} srv id server đang chọn
 * @param {{name: string}[]|null} apps danh sách app đã biết của server (null: chưa biết)
 * @param {string|null} last tên app đã xem gần nhất
 */
export function gitDeployHref(srv, apps, last) {
  if (Array.isArray(apps)) {
    if (last && apps.some((a) => a.name === last)) return href('app', { srv, app: last });
    if (apps.length === 1) return href('app', { srv, app: apps[0].name });
  }
  return href('apps', { srv });
}
