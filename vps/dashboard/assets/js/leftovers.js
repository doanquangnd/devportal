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
