/* VPS Portal: bộ biểu tượng SVG. Hình vẽ nằm trong sprite inline ở index.php (<symbol id="i-TÊN">);
 * icon() chỉ sinh thẻ <svg><use>. Thêm biểu tượng mới = thêm tên vào ICON_NAMES + một <symbol> trong index.php
 * (tests/ui-lint.test.mjs kiểm hai danh sách này khớp nhau). */
export const ICON_NAMES = [
  'check-circle', 'x-circle', 'triangle-alert', 'pause-circle', 'minus-circle', 'dashed-circle', 'info-circle',
  'search', 'plus', 'refresh', 'chevron-down', 'chevron-right', 'grid', 'servers', 'bell', 'list', 'globe', 'git-branch', 'activity', 'chip', 'box',
  'download', 'shield-check', 'terminal', 'lock', 'key', 'copy', 'external-link', 'upload', 'menu', 'more-horizontal',
];

/** icon('check-circle', 'chev') → <svg class="i chev">…; tên lạ trả '' (không bao giờ ném lỗi, không in tên thô ra HTML). */
export function icon(name, cls = '') {
  if (!ICON_NAMES.includes(name)) return '';
  const c = String(cls ?? '').replace(/[^a-z0-9 -]/g, '').trim();
  return `<svg class="i${c ? ' ' + c : ''}" aria-hidden="true" focusable="false"><use href="#i-${name}"></use></svg>`;
}
