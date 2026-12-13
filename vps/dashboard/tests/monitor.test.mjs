/* UI-07 / MON-01 / MON-02: trang Giám sát (monitor.js): sáu ô chỉ số, hai biểu đồ chính, giao diện ép sáng / tối. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { kpiTiles, renderKpis, MAIN_CHARTS, CHARTS, seriesFor, dark, initMonitor } = await import('../assets/js/monitor.js');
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
