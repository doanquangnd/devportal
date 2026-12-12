# Deferred items (phase 01)

## Từ plan 01-02

- **CORE-08 chưa phủ `backup.js` và `monitor.js`** (ngoài `files_modified` của 01-02, nên không sửa). Cùng kiểu lỗi: đọc `ctx.cur()` sau `await ask(...)`.
  - `vps/dashboard/assets/js/backup.js` `startJob` (~dòng 78-82): `post('job', { id: ctx.cur(), … })` sau `await ask(confirmMsg)`; dùng cho restore, backup ngay, tạo database, bật/tắt lịch backup. Restore ghi đè dữ liệu nên đáng ưu tiên.
  - `backup.js` ~dòng 117: `post('backup-push', { id: ctx.cur(), … })`.
  - `vps/dashboard/assets/js/monitor.js` ~dòng 255: `post('job', { id: ctx.cur(), kind: 'monitor-install' … })` sau `await ask(...)`.
  - Cách sửa giống 01-02: chụp `const srv = ctx.cur()` trước await đầu tiên, truyền `srv` vào `post` và `followJob(job, title, true, srv)` (đã hỗ trợ tham số `srv`).
