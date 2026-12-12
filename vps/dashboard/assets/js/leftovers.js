/* VPS Portal: Kiểm kê → "Còn sót" + "Thùng rác". Hàm thuần (không import, test được bằng node):
 * nhãn, danh sách ảnh hưởng cho hộp xác nhận ask(), điều kiện hiện nút, tham số gửi cho job.
 * Dashboard chỉ gửi (loại, id) hoặc mã thùng rác, kèm tên đã gõ khi xoá vĩnh viễn; agent tự suy đường dẫn và kiểm lại. */

export const LEFTOVER_LABEL = {
  unit: 'Unit systemd cũ',
  vhost: 'Vhost nginx cũ',
  dir: 'Thư mục mã nguồn cũ',
  backup: 'Backup của app đã xoá',
};

const label = (item) => LEFTOVER_LABEL[item?.type] || String(item?.type ?? 'Mục còn sót');
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map(String);

/** Cùng bộ lọc với RE_ARG của index.php: tên gõ để xác nhận đi trong tham số job nên phải qua được nó. */
const RE_NAME = /^[A-Za-z0-9@._-]{1,64}$/;

/** Tên người dùng phải gõ để xác nhận xoá vĩnh viễn: đoạn cuối (khác rỗng) của đường dẫn, bỏ dấu / ở cuối. */
export function typedFor(x) {
  const parts = String(x?.path || x?.original_path || '').split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

/** Các dòng mô tả mục (không có dòng "vào thùng rác"): đường dẫn, trỏ tới, dung lượng, chủ, app, nhắc tới, cảnh báo. */
function facts(item, fmt) {
  const out = [`Đường dẫn: ${item.path}`];
  const to = list(item.points_to).filter((p) => p !== item.path);
  if (to.length) out.push(`Trỏ tới: ${to.join(', ')}`);
  out.push(`Dung lượng: ${item.size == null ? 'không rõ' : fmt(item.size)}`);
  out.push(`Chủ sở hữu: ${item.owner ?? 'không rõ'}`);
  if (item.app) out.push(`Thuộc app: ${item.app}`);
  for (const r of list(item.refs)) out.push(`Được nhắc tới: ${r}`);
  if (item.warn) for (const w of list(item.warn)) out.push(w);
  return out;
}

/** Danh sách "Ảnh hưởng" của hộp xác nhận chuyển vào thùng rác. */
export function impactList(item, fmt) {
  return [...facts(item, fmt), 'Vào thùng rác 7 ngày, khôi phục được'];
}

/** Nút "Chuyển vào thùng rác" chỉ hiện khi không bị chặn và thùng rác còn chỗ (fits_trash null = không đo được: vẫn cho thử, agent kiểm lại). */
export function canTrash(item) {
  return list(item?.blocks).length === 0 && item?.fits_trash !== false;
}

export function askTrash(item, fmt) {
  return {
    title: 'Chuyển vào thùng rác: ' + label(item),
    body: 'Mục này sẽ được nén vào thùng rác và giữ 7 ngày. Trong thời gian đó bấm Khôi phục để trả lại nguyên trạng.',
    impact: impactList(item, fmt),
    danger: true,
    ok: 'Chuyển vào thùng rác',
  };
}

/** Agent chưa có lệnh leftovers / job dọn đồ: lỗi "lệnh không hợp lệ" hoặc "job không hợp lệ…" (không phải lỗi khác như đang bận). */
export function oldAgent(r) {
  if (!r || r.ok) return false;
  const text = [r.error, r.out].filter((x) => typeof x === 'string');
  return text.some((t) => /lệnh không hợp lệ/.test(t) || /^job không hợp lệ/.test(t));
}

/** D-02: "Xoá ngay" trên mục còn sót chỉ khi không bị chặn, thùng rác không đủ chỗ cho nó (fits_trash === false) và tên gõ được gửi đi hợp lệ. */
export function canDelete(item) {
  return list(item?.blocks).length === 0 && item?.fits_trash === false && RE_NAME.test(typedFor(item));
}

/** Xoá vĩnh viễn một mục còn sót: không qua thùng rác, gõ tên mới bấm được. */
export function askDelete(item, fmt) {
  return {
    title: 'Xoá vĩnh viễn: ' + label(item),
    body: 'Không qua thùng rác.',
    impact: [...facts(item, fmt), 'Thùng rác không đủ chỗ cho mục này', 'Không khôi phục được'],
    danger: true,
    ok: 'Xoá vĩnh viễn',
    typed: typedFor(item),
  };
}

/** Tham số job leftover-delete: [loại, id, tên đã gõ]; null khi tên không qua được bộ lọc của index.php. */
export function deleteParams(item) {
  const name = typedFor(item);
  return RE_NAME.test(name) && item?.type && item?.id ? [item.type, item.id, name] : null;
}

/** Khôi phục một mục trong thùng rác: trả về đúng chỗ cũ, không bắt gõ tên. */
export function askRestore(entry, fmt) {
  return {
    title: 'Khôi phục: ' + label(entry),
    body: 'Mục này sẽ được trả về chỗ cũ.',
    impact: [
      'Trả về: ' + entry.original_path,
      'Dung lượng: ' + (entry.size == null ? 'không rõ' : fmt(entry.size)),
      'Chủ sở hữu và quyền như lúc dọn',
      'Sẽ từ chối nếu chỗ cũ đã có lại',
    ],
    danger: false,
    ok: 'Khôi phục',
  };
}

/** Xoá vĩnh viễn một mục trong thùng rác: gõ tên mới bấm được. */
export function askPurge(entry, fmt) {
  return {
    title: 'Xoá vĩnh viễn khỏi thùng rác: ' + label(entry),
    body: 'Bản lưu trong thùng rác sẽ bị xoá hẳn, không đợi hết 7 ngày.',
    impact: [
      'Đường dẫn gốc: ' + entry.original_path,
      'Dung lượng: ' + (entry.size == null ? 'không rõ' : fmt(entry.size)),
      'Không khôi phục được',
    ],
    danger: true,
    ok: 'Xoá vĩnh viễn',
    typed: typedFor(entry),
  };
}

/** Tham số job trash-purge: [mã thùng rác, tên đã gõ]; null khi tên không hợp lệ. */
export function purgeParams(entry) {
  const name = typedFor(entry);
  return RE_NAME.test(name) && entry?.id ? [entry.id, name] : null;
}
