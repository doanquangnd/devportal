/* DOM giả tối thiểu để import các module dashboard (assets/js/*.js) dưới node, không cần trình duyệt.
 * Không đặt tên *.test.mjs nên `node --test` không coi đây là file test.
 *
 *   const dom = installFakeDom();          // gọi TRƯỚC khi import module dashboard
 *   dom.onFetch((req) => ({ ok: true }));  // trả JSON cho từng request; req = { url, method, body, n }
 *   ...
 *   dom.dispose();                         // dọn timer để tiến trình test thoát được
 */

/** Phần tử giả "dễ tính": thuộc tính lạ trả về hàm rỗng, nên mã dashboard gọi gì cũng không văng lỗi. */
function fakeElement(extra = {}) {
  const store = {
    content: 'test-token',
    innerHTML: '',
    textContent: '',
    value: '',
    hidden: false,
    style: {},
    dataset: {},
    returnValue: '',
    scrollTop: 0,
    clientHeight: 0,
    scrollHeight: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    removeEventListener() {},
    appendChild(c) { return c; },
    querySelector: () => fakeElement(),
    querySelectorAll: () => [],
    closest: () => null,
    matches: () => false,
    showModal() {},
    close() {},
    focus() {},
    remove() {},
    setAttribute() {},
    removeAttribute() {},
    getBoundingClientRect: () => ({ right: 0, bottom: 0, top: 0 }),
    ...extra,
  };
  return new Proxy(store, {
    get(t, p) {
      if (p in t) return t[p];
      if (typeof p === 'symbol' || p === 'then') return undefined; // không để Promise coi nó là thenable
      return () => {};
    },
    set(t, p, v) { t[p] = v; return true; },
  });
}

export function installFakeDom() {
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  const timers = new Set();
  // khoảng poll 1500 ms của chuỗi deploy rút xuống vài ms để test nhanh; timer được theo dõi để dispose() dọn hết
  globalThis.setInterval = (fn, ms, ...a) => { const t = realSetInterval(fn, Math.min(ms ?? 0, 5), ...a); timers.add(t); return t; };
  globalThis.setTimeout = (fn, ms, ...a) => { const t = realSetTimeout(fn, Math.min(ms ?? 0, 5), ...a); timers.add(t); return t; };

  const doc = new EventTarget();
  Object.assign(doc, {
    body: fakeElement(),
    querySelector: () => fakeElement(),
    querySelectorAll: () => [],
    getElementById: () => fakeElement(),
    createElement: () => fakeElement(),
    contains: () => true,
    documentElement: fakeElement(),   // dataset.theme cho test giao diện ép sáng / tối
  });
  const g = globalThis;
  g.document = doc;
  g.location = { hash: '' };
  g.CSS = { escape: (s) => String(s) };
  g.HTMLDetailsElement = class HTMLDetailsElement {};
  g.addEventListener ??= () => {};
  // trình duyệt: monitor.js đọc localStorage khi nạp, vẽ biểu đồ cần matchMedia / ResizeObserver / getComputedStyle
  const kv = new Map();
  g.localStorage = {
    getItem: (k) => (kv.has(k) ? kv.get(k) : null),
    setItem: (k, v) => { kv.set(k, String(v)); },
    removeItem: (k) => { kv.delete(k); },
  };
  g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.ResizeObserver = class ResizeObserver { observe() {} unobserve() {} disconnect() {} };
  g.MutationObserver = class MutationObserver { observe() {} disconnect() {} };
  g.getComputedStyle = () => ({ getPropertyValue: () => '' });

  const requests = [];
  let handler = () => ({ ok: true });
  g.fetch = async (url, opts = {}) => {
    const req = {
      url: String(url),
      method: opts.method || 'GET',
      body: opts.body ? JSON.parse(opts.body) : null,
      n: requests.length,
    };
    requests.push(req);
    const data = await handler(req);
    return { ok: true, status: 200, json: async () => data };
  };

  return {
    requests,
    onFetch(fn) { handler = fn; },
    /** id server mà một request mang theo: tham số `id` của ?part=… hoặc trường `id` của body ?act=… */
    serverOf(req) {
      const u = new URL(req.url, 'http://x/');
      return u.searchParams.has('act') ? req.body?.id : u.searchParams.get('id');
    },
    kindOf(req) {
      const u = new URL(req.url, 'http://x/');
      return u.searchParams.get('act') || u.searchParams.get('part');
    },
    dispose() {
      for (const t of timers) { clearInterval(t); clearTimeout(t); }
      timers.clear();
      globalThis.setInterval = realSetInterval;
      globalThis.setTimeout = realSetTimeout;
    },
  };
}
