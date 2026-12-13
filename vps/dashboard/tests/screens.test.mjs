/* Kiểm fixture chụp ảnh màn hình (tests/screens/): đủ phần dashboard đọc, đủ ba server mẫu, không lẫn dữ liệu thật hay dữ liệu mock-up.
 * Chỉ đọc file, không cần trình duyệt hay PHP. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const DASH = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, DASH), 'utf8');
const RAW = read('tests/screens/fixtures.json');
const fx = JSON.parse(RAW);

/** Cùng danh sách với UI-10 trong ui-lint.test.mjs: dữ liệu mẫu của bản mock-up trong đặc tả. */
const DENY = ['staging-02', 'build-03', 'shop-demo', 'old-blog', '38 lệnh', 'còn 8 phút', '64%', '1.94 GB'];

test('fixtures.json: đúng ba server mẫu lab-a, lab-b, lab-c', () => {
  const ids = fx.servers['*'].servers.map((s) => s.id);
  assert.deepEqual(ids, ['lab-a', 'lab-b', 'lab-c']);
});

test('fixtures.json: lab-a agent 0.10.0 đủ tính năng, lab-b agent 0.9.0 không có, lab-c mất kết nối kèm bản lưu', () => {
  const a = fx.status['lab-a'], b = fx.status['lab-b'], c = fx.status['lab-c'];
  assert.equal(a.ok, true);
  assert.equal(a.version, '0.10.0');
  for (const f of ['calls', 'commands', 'ram', 'app-1h', 'alert-rules']) assert.ok(a.features.includes(f), `lab-a thiếu tính năng ${f}`);
  assert.equal(b.ok, true);
  assert.equal(b.version, '0.9.0');
  assert.ok(!('features' in b), 'lab-b (0.9.0) không được có mảng features');
  assert.equal(c.ok, false);
  assert.match(c.error, /ssh/i, 'lab-c phải có lỗi SSH');
  assert.ok('conn' in c, 'lab-c thiếu khoá conn');
  assert.ok(c.cached && c.cached.ok === true && c.cached.time, 'lab-c thiếu bản status lưu có thời điểm');
});

/** Phần (part) mà frontend gọi get('<tên>', …) và được index.php trả lời ở nhánh GET ?part=. */
function partsFromFrontend() {
  const names = new Set();
  for (const f of readdirSync(new URL('assets/js/', DASH)).filter((x) => x.endsWith('.js'))) {
    const src = read('assets/js/' + f);
    for (const m of src.matchAll(/\bget\(\s*['"]([a-z0-9-]+)['"]/g)) names.add(m[1]);
  }
  // fleet.js nạp các phần qua bảng PARTS = [['apps', 'apps'], …] rồi call(part)
  const fleet = read('assets/js/fleet.js');
  for (const m of fleet.matchAll(/\[\s*'([a-z0-9-]+)'\s*,\s*'\1'\s*\]/g)) names.add(m[1]);
  return names;
}
function getCases() {
  const php = read('index.php');
  const start = php.indexOf("$part = $_GET['part']");
  const end = php.indexOf("$act = $_GET['act']");
  assert.ok(start > 0 && end > start, 'không tìm thấy nhánh GET ?part= trong index.php');
  return new Set([...php.slice(start, end).matchAll(/case '([a-z0-9-]+)':/g)].map((m) => m[1]));
}

test('fixtures.json: mọi phần GET mà giao diện gọi đều có fixture', () => {
  const cases = getCases();
  const used = [...partsFromFrontend()].filter((n) => cases.has(n));
  assert.ok(used.length >= 15, `chỉ tìm thấy ${used.length} phần được gọi, regex có thể đã hỏng`);
  for (const n of used) assert.ok(n in fx, `fixtures.json thiếu phần "${n}" (frontend gọi get('${n}'))`);
});

test('fixtures.json: không có tên server, user, miền thật hay dữ liệu mock-up', () => {
  for (const w of ['srv143', 'bibabibo', '.org', '.com', '.net', '.vn', 'github']) {
    assert.ok(!RAW.includes(w), `fixtures.json chứa "${w}"`);
  }
  for (const w of DENY) assert.ok(!RAW.includes(w), `fixtures.json chứa dữ liệu mock-up "${w}"`);
});

test('fixtures.json: mọi địa chỉ IPv4 nằm trong 192.0.2.0/24 (hoặc là 0.0.0.0 / 127.0.0.1 của cổng nghe)', () => {
  const ips = RAW.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || [];
  assert.ok(ips.length > 0, 'không thấy IP nào, regex có thể đã hỏng');
  for (const ip of ips) assert.ok(/^192\.0\.2\.\d{1,3}$/.test(ip) || ip === '0.0.0.0' || ip === '127.0.0.1', `IP ngoài dải TEST-NET-1: ${ip}`);
});

test('router.php: chỉ chạy dưới cli-server, bắt buộc VPSPORTAL_DATA, không nạp thư viện SSH', () => {
  const r = read('tests/screens/router.php');
  assert.match(r, /cli-server/, 'router thiếu kiểm tra cli-server');
  assert.match(r, /VPSPORTAL_DATA/, 'router thiếu kiểm tra VPSPORTAL_DATA');
  assert.ok(!r.includes('transport.php'), 'router không được nạp transport.php (SSH)');
  assert.ok(!/\b(ssh|proc_open|shell_exec|exec|system|passthru)\s*\(/.test(r), 'router không được chạy lệnh ngoài');
});

test('shoot.sh: dùng host-resolver-rules và xoá thư mục dữ liệu tạm khi thoát', () => {
  const s = read('tests/screens/shoot.sh');
  assert.equal((s.match(/host-resolver-rules/g) || []).length, 1);
  assert.match(s, /trap cleanup EXIT/);
  assert.match(s, /mktemp -d/);
});
