/* VPS Portal: phiên bản và khả năng của agent (vpsctl) trên một server — hàm thuần, không đụng DOM.
 * Agent cũ (chưa báo `types`) chỉ bị cảnh báo, không bao giờ bị chặn. */

/** Bản vpsctl tối thiểu mà dashboard này kỳ vọng (agent từ 0.9.0 trả schema/types/drivers). */
export const AGENT_MIN = '0.9.0';
/** Loại app mà agent cũ vẫn hỗ trợ (chưa khai báo `types`). */
const LEGACY_TYPES = ['static', 'python'];

/** So sánh số x.y.z: <0 nếu a cũ hơn b, 0 nếu bằng, >0 nếu a mới hơn. Phần thiếu / không phải số tính là 0. */
export function verCmp(a, b) {
  const part = (v, i) => {
    const n = parseInt(String(v ?? '').split('.')[i], 10);
    return Number.isNaN(n) ? 0 : n;
  };
  for (let i = 0; i < 3; i++) {
    const d = part(a, i) - part(b, i);
    if (d) return d;
  }
  return 0;
}

/**
 * Thông tin agent từ payload `status` / `version`.
 *  - chưa có payload  → { unknown: true, old: false, types: [] }: chưa biết thì không cảnh báo
 *  - thiếu `types` hoặc version < AGENT_MIN → old: true, types lùi về static + python
 */
export function agentInfo(st) {
  if (!st) return { version: null, types: [], schema: null, old: false, unknown: true };
  const hasTypes = Array.isArray(st.types);
  const version = st.version ?? null;
  return {
    version,
    types: hasTypes ? st.types : [...LEGACY_TYPES],
    schema: st.schema ?? null,
    old: !hasTypes || verCmp(version, AGENT_MIN) < 0,
    unknown: false,
  };
}

/** Các loại trong `wanted` mà agent hỗ trợ. Chưa biết trạng thái (unknown) thì giữ nguyên, không ẩn gì. */
export function visibleTypes(st, wanted) {
  const info = agentInfo(st);
  return info.unknown ? [...wanted] : wanted.filter((t) => info.types.includes(t));
}

/**
 * Agent có báo khả năng `name` không (vd. 'calls', 'commands')?
 *  - chưa có payload → true: chưa biết thì cho thử, không ẩn gì
 *  - payload không có mảng `features` (agent 0.9.0 trở xuống) → false, để giao diện lùi về cách cũ thay vì gọi lệnh agent không có
 */
export function hasFeature(st, name) {
  if (!st) return true;
  return Array.isArray(st.features) && st.features.includes(name);
}
