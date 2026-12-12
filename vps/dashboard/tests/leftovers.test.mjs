/* CLEAN-01/02 (phía dashboard): hộp xác nhận, điều kiện hiện nút và tham số job của "Còn sót" / "Thùng rác".
 * Quy tắc D-02: xoá vĩnh viễn luôn phải gõ tên; trên mục còn sót chỉ khi thùng rác không đủ chỗ. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../assets/js/leftovers.js';

/** Lấy hàm đã export; thiếu thì test hỏng bằng một lỗi assert rõ ràng thay vì TypeError khó đọc. */
const fn = (name) => {
  assert.equal(typeof L[name], 'function', `leftovers.js phải export hàm ${name}`);
  return L[name];
};
const fmt = (n) => n + ' B';

const unit = { type: 'unit', id: 'mail-checker-api.service', rule: 'unit-orphan', app: null, path: '/etc/systemd/system/mail-checker-api.service',
  points_to: ['/home/mailchecker/old'], size: 512, owner: 'root', refs: [], blocks: [], warn: null, fits_trash: true };
const dir = { type: 'dir', id: 'mailchecker', rule: 'adopt-dir', app: 'mailchecker', path: '/home/mailchecker/pokemon_mail_checker/',
  points_to: ['/home/mailchecker/pokemon_mail_checker/'], size: 900 * 1024 * 1024, owner: 'mailchecker', refs: ['nginx: old.conf'], blocks: [], warn: null, fits_trash: false };
const backup = { type: 'backup', id: 'baktest', rule: 'orphan-backup', app: null, path: '/var/backups/vpsportal/baktest', points_to: ['/var/backups/vpsportal/baktest'],
  size: 2048, owner: 'root', refs: [], blocks: [], warn: 'bản backup cuối của app đã xoá: 1 tệp, mới nhất 2026-12-12', fits_trash: false };
const entry = { id: '20261212-090000-unit-x.service', type: 'unit', item_id: 'x.service', original_path: '/etc/systemd/system/x.service', size: 300,
  time: 1790000000, expires_at: 1790600000, app: null };

test('typedFor lấy đoạn cuối của đường dẫn, bỏ dấu / ở cuối', () => {
  const typedFor = fn('typedFor');
  assert.equal(typedFor({ path: '/home/mailchecker/pokemon_mail_checker/' }), 'pokemon_mail_checker');
  assert.equal(typedFor({ path: '/var/backups/vpsportal/baktest' }), 'baktest');
  assert.equal(typedFor({ original_path: '/etc/systemd/system/x.service' }), 'x.service');
  assert.equal(typedFor({}), '');
});

test('canTrash sai đúng khi bị chặn hoặc thùng rác không đủ chỗ', () => {
  const canTrash = fn('canTrash');
  assert.equal(canTrash({ blocks: [], fits_trash: true }), true);
  assert.equal(canTrash({ blocks: [], fits_trash: null }), true, 'không đo được dung lượng: vẫn cho thử, agent kiểm lại');
  assert.equal(canTrash({ blocks: [], fits_trash: false }), false);
  assert.equal(canTrash({ blocks: ['x'], fits_trash: true }), false);
  assert.equal(canTrash({ blocks: ['x'], fits_trash: false }), false);
});

test('canDelete chỉ đúng khi không bị chặn và thùng rác không đủ chỗ (D-02)', () => {
  const canDelete = fn('canDelete');
  assert.equal(canDelete({ blocks: [], fits_trash: false, path: '/home/a/b' }), true);
  assert.equal(canDelete({ blocks: [], fits_trash: true, path: '/home/a/b' }), false, 'mục vừa thùng rác: không có Xoá ngay');
  assert.equal(canDelete({ blocks: [], fits_trash: null, path: '/home/a/b' }), false, 'không đo được: không mời xoá vĩnh viễn');
  assert.equal(canDelete({ blocks: ['x'], fits_trash: false, path: '/home/a/b' }), false);
  assert.equal(canDelete(dir), true);
  assert.equal(canDelete(unit), false);
});

test('canDelete sai khi tên không qua được bộ lọc tham số của index.php', () => {
  const canDelete = fn('canDelete');
  assert.equal(canDelete({ blocks: [], fits_trash: false, path: '/home/a/tên có dấu' }), false);
  assert.equal(canDelete({ blocks: [], fits_trash: false, path: '/home/a/co khoang trang' }), false);
  assert.equal(canDelete({ blocks: [], fits_trash: false, path: '/home/a/' + 'x'.repeat(65) }), false);
  assert.equal(canDelete({ blocks: [], fits_trash: false, path: '/home/a/' + 'x'.repeat(64) }), true);
});

test('deleteParams: [loại, id, tên gõ] và null khi tên không hợp lệ', () => {
  const deleteParams = fn('deleteParams');
  assert.deepEqual(deleteParams({ type: 'unit', id: 'mail-checker-api.service', path: '/etc/systemd/system/mail-checker-api.service' }),
    ['unit', 'mail-checker-api.service', 'mail-checker-api.service']);
  assert.deepEqual(deleteParams(dir), ['dir', 'mailchecker', 'pokemon_mail_checker']);
  assert.equal(deleteParams({ type: 'dir', id: 'x', path: '/home/a/tên có dấu' }), null);
  assert.equal(deleteParams({ type: 'dir', id: 'x', path: '/' }), null);
});

test('purgeParams: [mã thùng rác, tên gõ] và null khi tên không hợp lệ', () => {
  const purgeParams = fn('purgeParams');
  assert.deepEqual(purgeParams({ id: '20261212-090000-unit-x.service', original_path: '/etc/systemd/system/x.service' }),
    ['20261212-090000-unit-x.service', 'x.service']);
  assert.equal(purgeParams({ id: '20261212-090000-dir-a', original_path: '/home/a/tên có dấu' }), null);
});

test('askDelete: phải gõ tên, nói rõ không khôi phục được và vì sao được phép xoá ngay', () => {
  const askDelete = fn('askDelete');
  const o = askDelete(dir, fmt);
  assert.equal(o.danger, true);
  assert.equal(o.typed, fn('typedFor')(dir));
  assert.equal(o.typed, 'pokemon_mail_checker');
  assert.ok(o.impact.includes('Không khôi phục được'));
  assert.ok(o.impact.includes('Thùng rác không đủ chỗ cho mục này'));
  assert.ok(!o.impact.some((l) => /khôi phục được$/.test(l) && !/Không/.test(l)), 'không còn dòng "vào thùng rác 7 ngày, khôi phục được"');
  assert.ok(o.impact.some((l) => l.startsWith('Đường dẫn: ')));
});

test('askPurge: phải gõ đoạn cuối của original_path, không khôi phục được', () => {
  const askPurge = fn('askPurge');
  const o = askPurge(entry, fmt);
  assert.equal(o.danger, true);
  assert.equal(o.typed, 'x.service');
  assert.ok(o.impact.includes('Không khôi phục được'));
});

test('askRestore: không cần gõ, không danger, nói rõ trả về đâu', () => {
  const askRestore = fn('askRestore');
  const o = askRestore(entry, fmt);
  assert.equal(o.danger, false);
  assert.equal(o.typed, undefined);
  assert.ok(o.impact.includes('Trả về: /etc/systemd/system/x.service'));
  assert.ok(o.impact.includes('Sẽ từ chối nếu chỗ cũ đã có lại'));
});

test('askTrash: có thể hoàn tác nên không bắt gõ tên', () => {
  const askTrash = fn('askTrash');
  const o = askTrash(unit, fmt);
  assert.equal(o.typed, undefined);
  assert.ok(o.impact.some((l) => l.includes('khôi phục được')));
  assert.ok(o.title.includes('Unit systemd cũ'));
});

test('impactList: đường dẫn, trỏ tới, dung lượng, chủ, app, nhắc tới, cảnh báo, rồi dòng 7 ngày', () => {
  const impactList = fn('impactList');
  const l = impactList({ ...dir, size: null, warn: 'cảnh báo thử' }, fmt);
  assert.equal(l[0], 'Đường dẫn: /home/mailchecker/pokemon_mail_checker/');
  assert.ok(l.includes('Dung lượng: không rõ'));
  assert.ok(l.includes('Chủ sở hữu: mailchecker'));
  assert.ok(l.includes('Thuộc app: mailchecker'));
  const iRef = l.indexOf('Được nhắc tới: nginx: old.conf');
  assert.ok(iRef > l.indexOf('Thuộc app: mailchecker'), 'refs sau các dòng cố định');
  assert.ok(l.indexOf('cảnh báo thử') > iRef, 'warn sau refs');
  assert.equal(l.at(-1), 'Vào thùng rác 7 ngày, khôi phục được');
  assert.ok(impactList(unit, fmt).includes('Trỏ tới: /home/mailchecker/old'), 'unit mồ côi cho biết nó trỏ tới đâu');
  assert.ok(impactList(unit, fmt).includes('Dung lượng: 512 B'));
  assert.ok(!impactList(dir, fmt).some((x) => x.startsWith('Trỏ tới')), 'thư mục trỏ về chính nó: không lặp lại');
});

test('oldAgent nhận ra agent chưa có lệnh, không nhầm với lỗi khác', () => {
  const oldAgent = fn('oldAgent');
  assert.equal(oldAgent({ ok: false, error: 'lệnh không hợp lệ' }), true);
  assert.equal(oldAgent({ ok: false, out: 'job không hợp lệ. Có: app-build, …' }), true);
  assert.equal(oldAgent({ ok: false, error: 'Đang có thao tác khác chạy (việc nặng …)' }), false);
  assert.equal(oldAgent({ ok: true }), false);
  assert.equal(oldAgent(null), false);
});

test('mọi hàm đã khai báo trong plan đều được export', () => {
  for (const n of ['impactList', 'askTrash', 'askDelete', 'askRestore', 'askPurge', 'typedFor', 'canTrash', 'canDelete', 'deleteParams', 'purgeParams', 'oldAgent']) fn(n);
  assert.deepEqual(Object.keys(L.LEFTOVER_LABEL).sort(), ['backup', 'dir', 'unit', 'vhost']);
});
