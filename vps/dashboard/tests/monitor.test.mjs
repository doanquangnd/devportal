/* UI-07 / MON-01 / MON-02: trang Giám sát (monitor.js): sáu ô chỉ số, hai biểu đồ chính, giao diện ép sáng / tối. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { kpiTiles, renderKpis, MAIN_CHARTS, CHARTS, seriesFor, dark, initMonitor, servicesTable, apps1hTable, rulesCard, onRuleToggle, onRuleChange, sendTest } = await import('../assets/js/monitor.js');
after(() => dom.dispose());

const status = (over = {}) => ({
  ok: true, time: 1_800_000_060, cpus: 2, load: [0.5, 0.4, 0.3], cpu: { pct: 30, steal: 0 },
  mem: { used: 1000, total: 2000, available: 1000, swap_used: 100, swap_total: 1000 },
  disks: [{ mount: '/', used: 40, total: 100, free: 60 }], net: { rx: 5000, tx: 3000 }, ...over,
});
const by = (tiles, key) => tiles.find((t) => t.key === key);

test('kpiTiles: sáu ô theo thứ tự CPU, Tải, RAM, Swap, Đĩa, Mạng, mỗi ô có value, unit, remark', () => {
  const t = kpiTiles(status());
  assert.deepEqual(t.map((x) => x.key), ['cpu', 'load', 'ram', 'swap', 'disk', 'net']);
  assert.deepEqual(t.map((x) => x.label), ['CPU', 'Tải', 'RAM', 'Swap', 'Ổ đĩa /', 'Mạng']);
  for (const x of t) {
    assert.ok(x.value !== undefined && x.value !== '', x.key + ' thiếu value');
    assert.ok(x.remark, x.key + ' thiếu remark');
    assert.ok(x.html.includes('class="t-num"'), x.key);
  }
  assert.equal(by(t, 'cpu').unit, '%');
});

test('kpiTiles: CPU 73% cam "gần ngưỡng", RAM 50% xanh "ổn", Đĩa 90% đỏ "cao"', () => {
  const t = kpiTiles(status({ cpu: { pct: 73, steal: 0 }, mem: { used: 1000, total: 2000, available: 1000, swap_used: 0, swap_total: 0 }, disks: [{ mount: '/', used: 90, total: 100, free: 10 }] }));
  const cpu = by(t, 'cpu'), ram = by(t, 'ram'), disk = by(t, 'disk');
  assert.equal(cpu.value, '73');
  assert.equal(cpu.cls, 'warn');
  assert.match(cpu.remark, /gần ngưỡng/);
  assert.match(cpu.html, /class="tag warn"/);
  assert.equal(ram.cls, 'ok');
  assert.equal(ram.remark, 'ổn');
  assert.match(ram.html, /class="tag ok"/);
  assert.equal(disk.cls, 'bad');
  assert.equal(disk.remark, 'cao');
  assert.match(disk.html, /class="tag bad"/);
});

test('kpiTiles: Tải tính theo load1 / số nhân (từ 0.7 cam, từ 1 đỏ)', () => {
  const lv = (l1, cpus) => by(kpiTiles(status({ load: [l1, 0, 0], cpus })), 'load');
  assert.equal(lv(0.6, 2).cls, 'ok');     // 0.30
  assert.equal(lv(1.4, 2).cls, 'warn');   // 0.70
  assert.equal(lv(1.9, 2).cls, 'warn');
  assert.equal(lv(2, 2).cls, 'bad');      // 1.00
  assert.equal(lv(0.5, 1).value, '0.50');
  assert.match(lv(0.5, 2).unit, /2 nhân/);
});

test('kpiTiles: chưa có swap thì Swap báo cam "chưa có swap"', () => {
  const swap = by(kpiTiles(status({ mem: { used: 1, total: 2, available: 1, swap_used: 0, swap_total: 0 } })), 'swap');
  assert.equal(swap.value, '–');
  assert.equal(swap.cls, 'warn');
  assert.match(swap.remark, /chưa có swap/);
});

test('kpiTiles: Mạng hiện tốc độ từ mốc trước, chưa có mốc thì "đang đo"', () => {
  const none = by(kpiTiles(status()), 'net');
  assert.equal(none.value, '–');
  const prev = { rx: 5000 - 20480, tx: 3000 - 10240, time: 1_800_000_060 - 10 };
  const net = by(kpiTiles(status(), prev), 'net');
  assert.equal(net.value, '↓ 2');
  assert.equal(net.unit, 'KB/s');
  assert.equal(net.remark, '↑ 1 KB/s');
});

test('kpiTiles: bộ đếm mạng tụt (khởi động lại) không ra tốc độ âm', () => {
  const net = by(kpiTiles(status(), { rx: 9e9, tx: 9e9, time: 1_800_000_000 }), 'net');
  assert.ok(!net.value.includes('-'), net.value);
});

test('renderKpis ghi sáu ô vào #kpis', () => {
  const el = { innerHTML: '' };
  const real = document.querySelector;
  document.querySelector = (q) => (q === '#kpis' ? el : real(q));
  try { renderKpis(status(), null); } finally { document.querySelector = real; }
  assert.equal((el.innerHTML.match(/data-kpi="/g) || []).length, 6);
});

test('MAIN_CHARTS: cpuload và ramcomp; CHARTS (biểu đồ khác) không trùng id', () => {
  assert.deepEqual(MAIN_CHARTS.map((d) => d.id), ['cpuload', 'ramcomp']);
  assert.deepEqual(MAIN_CHARTS[0].metrics, ['cpu.pct', 'load']);
  assert.ok(CHARTS.length >= 8);
  const ids = [...MAIN_CHARTS, ...CHARTS].map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('seriesFor(ramcomp): ram.mysql, ram.phpfpm và mọi ram.app.<tên> (kèm nginx khi có)', () => {
  const ram = MAIN_CHARTS.find((d) => d.id === 'ramcomp');
  const series = { 'ram.mysql': [1], 'ram.phpfpm': [2], 'ram.app.shop': [3], 'ram.app.blog': [4], 'ram.system': [9], 'cpu.pct': [5] };
  assert.deepEqual(seriesFor(ram, { series }), ['ram.mysql', 'ram.phpfpm', 'ram.app.blog', 'ram.app.shop']);
  const withNginx = seriesFor(ram, { series: { ...series, 'ram.nginx': [6] } });
  assert.deepEqual(withNginx.slice(0, 3), ['ram.mysql', 'ram.nginx', 'ram.phpfpm']);
});

test('seriesFor(ramcomp): số liệu không có ram.* (agent 0.9.0) trả []', () => {
  const ram = MAIN_CHARTS.find((d) => d.id === 'ramcomp');
  assert.deepEqual(seriesFor(ram, { series: { 'cpu.pct': [1], 'mem.used': [2] } }), []);
  assert.deepEqual(seriesFor(ram, null), []);
  assert.deepEqual(seriesFor(ram, { ok: true }), []);
});

test('seriesFor(cpuload): hai đường cpu.pct và load', () => {
  const d = MAIN_CHARTS[0];
  assert.deepEqual(seriesFor(d, { series: { load: [1], 'cpu.pct': [2], 'mem.used': [3] } }), ['cpu.pct', 'load']);
});

test('dark(): data-theme ép tối / sáng thắng matchMedia, không có thì theo matchMedia', () => {
  const root = document.documentElement;
  const real = globalThis.matchMedia;
  try {
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
    root.dataset.theme = 'dark';
    assert.equal(dark(), true);
    globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
    root.dataset.theme = 'light';
    assert.equal(dark(), false);
    delete root.dataset.theme;
    assert.equal(dark(), true);
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
    assert.equal(dark(), false);
  } finally { globalThis.matchMedia = real; delete root.dataset.theme; }
});

test('initMonitor chạy được dưới fake dom (localStorage, matchMedia, ResizeObserver, MutationObserver)', () => {
  assert.doesNotThrow(() => initMonitor({ cur: () => 'A', status: () => null }));
});

/* ---------- bảng dịch vụ ---------- */
const svc = (unit, extra = {}) => ({ unit, desc: 'mô tả ' + unit, active: 'active', sub: 'running', enabled: 'enabled', mem: 50 * 1024 * 1024, ...extra });
const svcStatus = (over = {}) => status({
  versions: { nginx: '1.24.0', php_fpm: ['8.3'], mysql: '8.0.36', mariadb: false, redis: '7.0.15' },
  services: [svc('nginx.service'), svc('php8.3-fpm.service'), svc('mysql.service'), svc('ssh.service'),
    svc('redis-server.service', { active: 'inactive', sub: 'dead' })],
  ports: [{ port: 80, proto: 'tcp', addr: '0.0.0.0', proc: 'nginx', pid: 1 }, { port: 443, proto: 'tcp', addr: '0.0.0.0', proc: 'nginx', pid: 1 },
    { port: 80, proto: 'tcp6', addr: '::', proc: 'nginx', pid: 1 }, { port: 3306, proto: 'tcp', addr: '127.0.0.1', proc: 'mysqld', pid: 2 },
    { port: 22, proto: 'tcp', addr: '0.0.0.0', proc: 'sshd', pid: 3 }], ...over,
});
const rowOf = (html, unit) => html.split('<tr').find((r) => r.includes(`data-log-unit="${unit}"`)) || '';

test('servicesTable: một dòng mỗi dịch vụ, có phiên bản, RAM, cổng, thao tác', () => {
  const html = servicesTable(svcStatus(), { svc_restarts_24h: { 'nginx.service': 2, 'mysql.service': 0 } });
  for (const h of ['Dịch vụ', 'Trạng thái', 'RAM', 'Restart 24 giờ', 'Cổng', 'Thao tác']) assert.ok(html.includes('>' + h + '<'), 'thiếu cột ' + h);
  assert.equal((html.match(/data-log-unit=/g) || []).length, 5);
  const ng = rowOf(html, 'nginx.service');
  assert.match(ng, /1\.24\.0/);
  assert.match(ng, /50\.0 MB/);
  assert.match(ng, /80, 443/);
  assert.ok(!/80, 443, 80/.test(ng), 'cổng trùng v4/v6 phải gộp');
  assert.match(ng, /data-svc="reload"/);
  assert.match(rowOf(html, 'mysql.service'), /8\.0\.36/);
  assert.match(rowOf(html, 'mysql.service'), /3306/);
  assert.match(rowOf(html, 'php8.3-fpm.service'), /8\.3/);
  assert.match(rowOf(html, 'redis-server.service'), /7\.0\.15/);
});

test('servicesTable: Restart 24 giờ lấy từ svc_restarts_24h, thiếu thì "–", lớn hơn 0 thì cam', () => {
  const html = servicesTable(svcStatus(), { svc_restarts_24h: { 'nginx.service': 3, 'mysql.service': 0 } });
  assert.match(rowOf(html, 'nginx.service'), /class="tag warn"[^>]*>.*3/s);
  assert.match(rowOf(html, 'mysql.service'), /<td class="num">0<\/td>/);
  assert.match(rowOf(html, 'ssh.service'), /<td class="num">–<\/td>\s*<td class="mono">/);   // không có khoá = chưa đo
  const none = servicesTable(svcStatus(), null);
  assert.ok(!/class="tag warn"/.test(rowOf(none, 'nginx.service')));
  assert.match(rowOf(none, 'nginx.service'), /<td class="num">–<\/td>\s*<td class="mono">/);
});

test('servicesTable: chú thích nginx -t và Restart 24 giờ là số lần tự khởi động lại; không nêu lý do dừng', () => {
  const html = servicesTable(svcStatus(), {});
  assert.match(html, /nginx -t/);
  assert.match(html, /tự khởi động lại/);
  assert.ok(!/không app nào cần/.test(html));
});

test('servicesTable: tên unit và mô tả từ agent được escape', () => {
  const evil = svc('x"><img src=x onerror=alert(1)>.service', { desc: '<script>alert(2)</script>' });
  const html = servicesTable(svcStatus({ services: [evil] }), { svc_restarts_24h: {} });
  assert.ok(!html.includes('<img'), 'unit chưa escape');
  assert.ok(!html.includes('<script>'), 'desc chưa escape');
  assert.match(html, /&lt;script&gt;/);
});

test('servicesTable: chưa có trạng thái thì báo đang tải, không văng lỗi', () => {
  assert.match(servicesTable(null, null), /đang tải|Chưa có/);
});

/* ---------- bảng app 1 giờ ---------- */
const m1h = (apps_1h) => ({ ok: true, apps_1h, series: {}, last: { app: {} } });

test('apps1hTable: 1.200 request, 3 lỗi 5xx đỏ, p95 200 ms, health 200 · 85 ms', () => {
  const html = apps1hTable(m1h({ shop: { req: 1200, s5: 3, p95: 200, hc: 200, hms: 85, state: 'active' } }), {}, { features: ['app-1h'] });
  for (const h of ['App', 'Request', '5xx', 'p95', 'Health']) assert.ok(html.includes('>' + h + '<'), 'thiếu cột ' + h);
  assert.match(html, /<td class="num">1\.200<\/td>/);
  assert.match(html, /class="tag bad"[^>]*>.*<span>3<\/span>/s);
  assert.match(html, />200 ms</);
  assert.match(html, /class="tag ok"[^>]*>.*<span>200 · 85 ms<\/span>/s);
});

test('apps1hTable: app đang tắt ghi "Đang tắt" (tag off) và gạch ngang các cột số', () => {
  const html = apps1hTable(m1h({ blog: { req: null, s5: null, p95: null, hc: null, hms: null, state: 'inactive' } }), {}, { features: ['app-1h'] });
  assert.match(html, /class="tag off"[^>]*>.*Đang tắt/s);
  assert.equal((html.match(/<td class="num">–<\/td>/g) || []).length, 3);
});

test('apps1hTable: p95 vượt bucket cuối hiện "> 3200 ms"; health 5xx đỏ, 4xx cam, 0 là không phản hồi', () => {
  const html = apps1hTable(m1h({
    a: { req: 5, s5: 0, p95: 3200, p95_over: true, hc: 502, hms: 30, state: 'active' },
    b: { req: 5, s5: 0, p95: 90, hc: 404, hms: 30, state: 'active' },
    c: { req: 5, s5: 0, p95: 90, hc: 0, hms: null, state: 'active' },
  }), {}, null);
  assert.match(html, /&gt; 3200 ms/);
  assert.match(html, /class="tag bad"[^>]*>.*502 · 30 ms/s);
  assert.match(html, /class="tag warn"[^>]*>.*404/s);
  assert.match(html, /không phản hồi/);
});

test('apps1hTable: agent 0.9.0 (không có apps_1h) dùng số trung bình hiện có, nhắc cập nhật, cột p95 gạch ngang', () => {
  const cur = { shop: { req: 12, s5: 1, hc: 200, hms: 40, state: 'active' } };
  const html = apps1hTable({ ok: true, series: {}, last: { app: cur } }, cur, { features: ['calls'] });
  assert.match(html, /Agent chưa có p95 \(cần vpsctl 0\.10\.0\)/);
  assert.match(html, /<td class="num">12<\/td>/);
  assert.match(html, /<td class="num">–<\/td>/);
  assert.ok(!/ ms<\/td>/.test(html.split('<tbody>')[1].replace(/<span>[^<]*<\/span>/g, '')), 'cột p95 không được có số');
});

test('apps1hTable: agent có apps_1h nhưng status không khai app-1h vẫn lùi về cách cũ', () => {
  const html = apps1hTable(m1h({ shop: { req: 1, s5: 0, p95: 5, hc: 200, hms: 10, state: 'active' } }), { shop: { req: 7, hc: 200, hms: 9, state: 'active' } }, { features: ['calls'] });
  assert.match(html, /cần vpsctl 0\.10\.0/);
  assert.match(html, /<td class="num">7<\/td>/);
});

test('apps1hTable: tên app được escape; không có app thì báo trống', () => {
  const html = apps1hTable(m1h({ '<b>x</b>': { req: 1, s5: 0, p95: 5, hc: 200, hms: 10, state: 'active' } }), {}, null);
  assert.ok(!html.includes('<b>x</b>'));
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(apps1hTable(m1h({}), {}, null), /Chưa có app/);
});

/* ---------- quy tắc cảnh báo (MON-02, D-06) ---------- */
const cfg = (over = {}) => ({
  enabled: true, telegram_token: '', chat_id: '123456789', ram_avail_pct: 10, swap_pct: 80, disk_pct: 85, cpu_pct: 95,
  down_minutes: 3, ssl_days: 14, remind_hours: 6,
  rules: { site: true, ram: true, disk: true, svc: true, ssl: true, job: true, swap: true, cpu: true }, ...over,
});
const feat = (...f) => ({ features: f });
const switches = (html) => [...html.matchAll(/<input\b[^>]*role="switch"[^>]*>/g)].map((m) => m[0]);

let CUR = 'A';
let ST = feat('alert-rules');
const useServer = (id, st = feat('alert-rules')) => { CUR = id; ST = st; initMonitor({ cur: () => CUR, status: () => ST }); dom.requests.length = 0; };
const toasts = [];
const realCreate = document.createElement;
document.createElement = (...a) => { const el = realCreate(...a); toasts.push(el); return el; };
const toastClasses = () => toasts.map((e) => e.className).filter(Boolean);

test('rulesCard: tám công tắc native role="switch" theo thứ tự site, ram, disk, svc, ssl, job rồi nhóm Khác (swap, cpu)', () => {
  useServer('A');
  const html = rulesCard(cfg(), feat('alert-rules'), 'A');
  const sw = switches(html);
  assert.equal(sw.length, 8);
  assert.deepEqual(sw.map((x) => x.match(/data-rule="(\w+)"/)[1]), ['site', 'ram', 'disk', 'svc', 'ssl', 'job', 'swap', 'cpu']);
  for (const x of sw) { assert.match(x, /type="checkbox"/); assert.match(x, /data-srv="A"/); assert.match(x, /\schecked/); assert.ok(!/disabled/.test(x)); }
  assert.ok(html.indexOf('>Khác<') > html.indexOf('data-rule="job"') && html.indexOf('>Khác<') < html.indexOf('data-rule="swap"'));
  assert.ok(!/style="/.test(html));
});

test('rulesCard: nhãn dùng ngưỡng thật của server', () => {
  const html = rulesCard(cfg({ down_minutes: 5, ram_avail_pct: 20, disk_pct: 88, ssl_days: 21, swap_pct: 70, cpu_pct: 90 }), feat('alert-rules'), 'A');
  for (const t of ['Site không phản hồi (health lỗi 5 lần liên tiếp)', 'RAM trên 80% trong 5 phút', 'Đĩa trên 88%', 'SSL còn dưới 21 ngày',
    'Deploy lỗi hoặc tự rollback (mọi job lỗi)', 'Swap trên 70% trong 10 phút', 'CPU trên 90% trong 15 phút']) assert.ok(html.includes(t), 'thiếu nhãn: ' + t);
  const d = rulesCard(cfg(), feat('alert-rules'), 'A');
  for (const t of ['Site không phản hồi (health lỗi 3 lần liên tiếp)', 'RAM trên 90% trong 5 phút', 'Đĩa trên 85%', 'SSL còn dưới 14 ngày']) assert.ok(d.includes(t), 'thiếu nhãn: ' + t);
});

test('rulesCard: "Dịch vụ dừng bất thường" kèm ghi chú D-06, chưa phân biệt dừng có chủ đích', () => {
  const html = rulesCard(cfg(), feat('alert-rules'), 'A');
  assert.ok(html.includes('Dịch vụ dừng bất thường'));
  assert.ok(html.includes('Báo cả khi dịch vụ bị dừng từ dashboard; bản này chưa phân biệt dừng có chủ đích.'));
});

test('rulesCard: công tắc phản ánh config.rules (luật tắt không có checked)', () => {
  const sw = switches(rulesCard(cfg({ rules: { site: true, ram: false, disk: true, svc: true, ssl: true, job: true, swap: false, cpu: true } }), feat('alert-rules'), 'A'));
  const off = sw.filter((x) => !/\schecked/.test(x)).map((x) => x.match(/data-rule="(\w+)"/)[1]);
  assert.deepEqual(off, ['ram', 'swap']);
});

test('rulesCard: config không có rules (agent 0.9.0) thì công tắc bị khoá kèm lời nhắc cập nhật', () => {
  const { rules, ...old } = cfg();
  const html = rulesCard(old, feat('calls'), 'A');
  const sw = switches(html);
  assert.equal(sw.length, 8);
  for (const x of sw) assert.match(x, /\sdisabled/);
  assert.match(html, /vpsctl 0\.10\.0/);
});

test('rulesCard: status không khai alert-rules cũng khoá công tắc; chưa có status thì cho thử', () => {
  for (const x of switches(rulesCard(cfg(), feat('calls'), 'A'))) assert.match(x, /\sdisabled/);
  for (const x of switches(rulesCard(cfg(), null, 'A'))) assert.ok(!/disabled/.test(x));
});

test('rulesCard: nút "Gửi thử tin nhắn" mang data-srv, mục "Ngưỡng và Telegram" thu gọn chứa form cũ', () => {
  const html = rulesCard(cfg(), feat('alert-rules'), 'A');
  assert.match(html, /<button[^>]*data-m="test"[^>]*data-srv="A"[^>]*>Gửi thử tin nhắn<\/button>/);
  const det = html.match(/<details class="sec"(?![^>]*\bopen\b)[^>]*>[\s\S]*?<\/details>/)[0];
  assert.match(det, /Ngưỡng và Telegram/);
  assert.match(det, /<form id="alertForm"[^>]*data-srv="A"/);
  for (const k of ['telegram_token', 'chat_id', 'ram_avail_pct', 'swap_pct', 'disk_pct', 'cpu_pct', 'down_minutes', 'ssl_days', 'remind_hours', 'enabled']) assert.ok(det.includes(`name="${k}"`), 'form thiếu ' + k);
  assert.ok(html.indexOf('Gửi thử tin nhắn') < html.indexOf('Ngưỡng và Telegram'));
});

test('rulesCard: chat_id và id server được escape', () => {
  const html = rulesCard(cfg({ chat_id: '"><script>x</script>' }), feat('alert-rules'), 'A"><img src=x>');
  assert.ok(!html.includes('<script>') && !html.includes('<img'));
});

test('onRuleToggle: gửi alert-config tới server đã chụp lúc bấm (A) dù đang chọn server khác (B)', async () => {
  useServer('B');
  dom.onFetch((req) => (dom.kindOf(req) === 'alert-config' ? { ok: true, out: 'ok' } : { ok: true }));
  const r = await onRuleToggle({ rule: 'ram', srv: 'A' }, false);
  assert.equal(r.ok, true);
  const post = dom.requests.find((q) => dom.kindOf(q) === 'alert-config');
  assert.equal(post.method, 'POST');
  assert.deepEqual(post.body, { id: 'A', config: { rules: { ram: false } } });
  assert.ok(dom.requests.every((q) => dom.serverOf(q) !== 'B'), 'không được đụng server B');
  assert.ok(!dom.requests.some((q) => dom.kindOf(q) === 'alerts'), 'không nạp lại cảnh báo khi server đã đổi');
});

test('onRuleToggle: thành công trên server đang chọn thì đọc lại trạng thái từ agent', async () => {
  useServer('A');
  dom.onFetch((req) => (dom.kindOf(req) === 'alert-config' ? { ok: true, out: 'ok' }
    : dom.kindOf(req) === 'alerts' ? { ok: true, config: cfg({ rules: { ...cfg().rules, ram: false } }), active: [], log: [] } : { ok: true }));
  const r = await onRuleToggle({ rule: 'ram', srv: 'A' }, false);
  assert.equal(r.ok, true);
  const again = dom.requests.filter((q) => dom.kindOf(q) === 'alerts');
  assert.equal(again.length, 1);
  assert.equal(dom.serverOf(again[0]), 'A');
});

test('onRuleChange: lưu lỗi thì công tắc về trạng thái cũ, mở khoá lại và hiện toast lỗi', async () => {
  useServer('A');
  toasts.length = 0;
  dom.onFetch((req) => (dom.kindOf(req) === 'alert-config' ? { ok: false, out: 'rules: khóa lạ' } : { ok: true }));
  const input = { checked: false, disabled: false, dataset: { rule: 'ram', srv: 'A' } };   // người dùng vừa gạt tắt
  const p = onRuleChange(input);
  assert.equal(input.disabled, true, 'khoá công tắc trong lúc lưu');
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(input.checked, true);
  assert.equal(input.disabled, false);
  assert.ok(toastClasses().some((c) => /toast bad/.test(c)), 'phải có toast lỗi: ' + toastClasses());
});

test('onRuleChange: lưu được thì giữ trạng thái người dùng chọn', async () => {
  useServer('A');
  dom.onFetch((req) => (dom.kindOf(req) === 'alert-config' ? { ok: true, out: 'ok' } : { ok: true, config: cfg(), active: [], log: [] }));
  const input = { checked: false, disabled: false, dataset: { rule: 'cpu', srv: 'A' } };
  const r = await onRuleChange(input);
  assert.equal(r.ok, true);
  assert.equal(input.checked, false);
});

test('sendTest: gửi thử tin nhắn tới server của nút (A), không phải server đang chọn (B)', async () => {
  useServer('B');
  dom.onFetch(() => ({ ok: true, out: 'Đã gửi' }));
  await sendTest('A');
  const post = dom.requests.find((q) => dom.kindOf(q) === 'alert-test');
  assert.deepEqual(post.body, { id: 'A' });
  assert.ok(dom.requests.every((q) => dom.serverOf(q) !== 'B'));
});

test('monitor.js không còn thuộc tính style="…" nào', () => {
  const src = readFileSync(new URL('../assets/js/monitor.js', import.meta.url), 'utf8');
  assert.equal((src.match(/style="/g) || []).length, 0);
});
