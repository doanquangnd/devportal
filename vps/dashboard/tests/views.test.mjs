/* UI-01: nhãn trạng thái tag(), biểu tượng icon() và toast() sinh đúng markup (biểu tượng SVG + chữ, thoát HTML). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeDom } from './fake-dom.mjs';

const dom = installFakeDom();
const { tag } = await import('../assets/js/core.js');
const { icon, ICON_NAMES } = await import('../assets/js/icons.js');
after(() => dom.dispose());

test('tag ok: dùng biểu tượng check-circle, bỏ ký hiệu ✓ cũ ở đầu chữ', () => {
  const h = tag('ok', '✓ chạy');
  assert.ok(h.includes('#i-check-circle'));
  assert.ok(h.includes('>chạy<'));
  assert.ok(!h.includes('✓'));
});

test('tag: mỗi mức có biểu tượng riêng', () => {
  assert.ok(tag('warn', '▲ gần ngưỡng').includes('#i-triangle-alert'));
  const bad = tag('bad', '● 502');
  assert.ok(bad.includes('#i-x-circle'));
  assert.ok(bad.includes('>502<'));
  assert.ok(!bad.includes('●'));
  assert.ok(tag('off', 'Đang tắt').includes('#i-pause-circle'));
  assert.ok(tag('unk', 'không rõ').includes('#i-minus-circle'));
  assert.ok(tag('none', 'chưa quản lý').includes('#i-dashed-circle'));
});

test('tag acc và tag trung tính không có biểu tượng', () => {
  assert.ok(!tag('acc', 'đang chạy').includes('<svg'));
  assert.ok(!tag('', 'x').includes('<svg'));
});

test('tag rỗng chữ: có từ đọc cho trình đọc màn hình', () => {
  assert.ok(tag('bad', '').includes('<span class="sr-only">lỗi</span>'));
  assert.ok(tag('ok', '').includes('>ổn<'));
  assert.ok(tag('off', '').includes('>đang tắt<'));
  assert.ok(tag('none', '').includes('>chưa quản lý<'));
});

test('tag thoát HTML ở chữ, lớp và title', () => {
  assert.ok(tag('ok', '<b>').includes('&lt;b&gt;'));
  assert.ok(!tag('ok', '<b>').includes('<b>'));
  assert.ok(tag('ok', 'x', 'a"b').includes('title="a&quot;b"'));
  assert.ok(tag('ok"><i', 'x').includes('&quot;&gt;&lt;i'));
});

test('icon: chỉ nhận tên trong ICON_NAMES, lớp phụ bị lọc ký tự', () => {
  assert.equal(icon('check-circle'), '<svg class="i" aria-hidden="true" focusable="false"><use href="#i-check-circle"></use></svg>');
  assert.equal(icon('nope'), '');
  assert.equal(icon('"><script>'), '');
  const h = icon('check-circle', 'x"y');
  assert.ok(h.includes('class="i xy"'), h);
  assert.ok(ICON_NAMES.includes('check-circle'));
});
