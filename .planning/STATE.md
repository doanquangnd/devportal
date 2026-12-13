---
gsd_state_version: "1.0"
current_phase: "01.1"
current_phase_name: UI redesign per docs spec
status: executing
stopped_at: Completed 01.1-10-PLAN.md
last_updated: "2026-12-13T07:41:45.433Z"
last_activity: 2026-12-13
last_activity_desc: Phase 01.1 execution started
state_head: 1bde5bd23a5e61baca8ba00c7cb6b5a334992f41
progress:
  total_phases: 9
  completed_phases: 0
  total_plans: 24
  completed_plans: 20
  percent: 0
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-12-12)

**Core value:** Deploying and running an app on the VPS must be safe and boring: a deploy never takes a live site down (blue/green + health check, old version kept on failure), and the owner can see at a glance whether everything is fine.
**Current focus:** Phase 01.1 — UI redesign per docs spec

## Current Position

Phase: 01.1 (UI redesign per docs spec) — EXECUTING
Plan: 11 of 11
Status: Ready to execute
Last activity: 2026-12-13 — Phase 01.1 execution started

Progress: [░░░░░░░░░░] 0%

## Performance Metrics

**Velocity:**
- Total plans completed: 0
- Average duration: -
- Total execution time: 0.0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| - | - | - | - |

**Recent Trend:**
- Last 5 plans: -
- Trend: -

*Updated after each plan completion*
**Per-Plan Metrics:**

| Plan | Duration | Tasks | Files |
|------|----------|-------|-------|
| Phase 01 P01 | 8min | 2 tasks | 18 files |
| Phase 01 P02 | 40 min | 3 tasks | 9 files |
| Phase 01 P03 | 5 min | 2 tasks | 2 files |
| Phase 01 P04 | 15 min | 3 tasks | 7 files |
| Phase 01 P05 | 25 min | 3 tasks | 3 files |
| Phase 01 P06 | 12 min | 3 tasks | 7 files |
| Phase 01 P07 | 11 min | 3 tasks | 2 files |
| Phase 01 P12 | 11min | 3 tasks | 2 files |
| Phase 01 P13 | 10 min | 2 tasks | 12 files |
| Phase 01 P08 | 25 min | 2 tasks | 6 files |
| Phase 01.1 P01 | 6 min | 3 tasks | 13 files |
| Phase 01.1 P02 | 8min | 3 tasks | 5 files |
| Phase 01.1 P03 | 30min | 3 tasks | 6 files |
| Phase 01.1 P04 | 22min | 3 tasks | 4 files |
| Phase 01.1 P05 | 45min | 3 tasks | 11 files |
| Phase 01.1 P07 | 35min | 3 tasks | 7 files |
| Phase 01.1 P06 | 18min | 3 tasks | 7 files |
| Phase 01.1 P08 | 13 min | 3 tasks | 7 files |
| Phase 01.1 P09 | 5 min | 3 tasks | 10 files |
| Phase 01.1 P10 | 55min | 2 tasks | 11 files |

## Accumulated Context

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- [Roadmap]: Runtime order is Node API/worker → plain PHP → Laravel → Node SSR → WordPress; SSR may swap ahead of PHP/Laravel if an SSR app is needed first
- [Roadmap]: WordPress is git-managed with the release model (not in-place); classic in-place mode deferred to v2 (WP-05)
- [Roadmap]: Agent foundation (CORE) before any new runtime; deploy history + env editing on mailchecker and the wizard shell before new types, so each type ships with its wizard card
- [Roadmap]: Plain PHP and Laravel merged into one phase (coarse granularity); can be split with `/gsd-phase` if a checkpoint is wanted
- [Roadmap]: CI-01 lands in Phase 4 (first runtime) so Node 24 runtime and CI build agree; ENV-04 lands in Phase 6 where build-time vars (`NEXT_PUBLIC_*`) are real
- [Phase 01]: 01-01: golden fixtures normalize release ids and tmp root in render fixtures too; dry-* only via UPDATE_GOLDEN=1, render-* only via UPDATE_RENDER_GOLDEN=1 (pinned by render.sha256)
- [Phase 01]: 01-02: visibleTypes giữ nguyên mọi loại khi chưa có status; agent cũ lùi về static + python, chỉ cảnh báo không chặn
- [Phase 01]: 01-02: chụp server một lần lúc bấm (const srv = ctx.cur() trước await đầu tiên) cho mọi thao tác theo server; refresh chỉ khi srv === ctx.cur()
- [Phase 01]: [01-03] SPEC_SCHEMA = 2 chỉ mang schema + runtime; load_spec là nơi duy nhất đọc spec (strict cho đường ghi, tolerant cho danh sách)
- [Phase 01]: [01-03] app-save từ chối ghi đè spec trên đĩa có schema mới hơn; spec_save ghi nguyên tử và giữ .v1.bak một lần; 01-12 phải dùng spec_save và truyền old vào app_validate
- [Phase 01]: [01-04] CORE-05 phủ cả chuỗi deploy trong Phase 1 bằng dấu deploy theo app (file locks/deploy-<app>.json, token @dc.<hex16>, TTL 2400s); deploy-hold chạy đầu mọi chuỗi dashboard, deploy-release khi chuỗi dừng giữa chừng
- [Phase 01]: [01-04] cmd__run nhả flock và làm mới/nhả dấu trước khi ghi .exit; khóa app/heavy chỉ lấy trong cmd__run (không reentrant), heavy trước app
- [Phase 01]: 01-05: config_lock là no-op khi DRY; ConfigTxn ghi trạng thái trước theo từng bước để rollback ngược; app delete dùng tên backup en-/av- khác nhau cho link và file vhost
- [Phase 01]: 01-06: run_capped passes MemoryMax=600M and MemorySwapMax=0 verbatim to systemd-run (no --quiet) so oom-kill lands in the job log
- [Phase 01]: 01-06: repo_git refuses (names the offending path) instead of chowning repo.git; root git only in an agent-owned repo.git with GIT prefix (hooks and fsmonitor off)
- [Phase 01]: 01-06: adopt.from fallback reads only a bundle built by the old directory owner under run_capped; protected users (bibabibo) are never scanned or fetched
- [Phase 01]: 01-07: leftover_guard là hàng rào cuối (realpath, symlink, mount, allowlist theo loại, APPS_ROOT, home, PROTECTED_USERS, dpkg -S); job dùng leftover_detect(keep_guarded=True) để báo đủ lý do
- [Phase 01]: 01-07: adopt.unit/adopt.vhost của adoption CHƯA xong không bao giờ bị liệt kê; của app đã xong không tính là dùng (miễn trừ app chủ sở hữu, Pitfall 10)
- [Phase 01]: 01-07: thư mục rỗng cỡ 0 (du -sb tính cả thư mục); chuỗi nhắc tới đường dẫn trong chú thích nginx/unit vẫn chặn (an toàn hơn)
- [Phase 01]: 01-12: _adopt_spec truyền spec đang lưu làm old cho app_validate: ports giữ nguyên khi xoá/đặt lại adopt.*; spec đã xoá được validate trước khi đụng vào mục
- [Phase 01]: 01-12: vhost chỉ đổi qua vhost_move (ConfigTxn dưới config_lock); xoá vĩnh viễn leftover chỉ khi thùng rác hết chỗ và tên khớp (D-02)
- [Phase 01]: 01-13: preflight memory uses the owner-amended extra-instance formula (min(MemoryMax, max(1.25 x current, 150 MiB)) + 150 MiB); PF_* constants are first guesses to calibrate in 01-09
- [Phase 01]: 01-13: MemoryCurrent UINT64_MAX is treated as no reading; same-release restart adds old usage to MemAvailable; static-only skips RAM
- [Phase 01]: 01-08: canDelete exige fits_trash === false và tên gõ qua RE_ARG; fits_trash null (không đo được) chỉ cho thử chuyển vào thùng rác, không mời xoá vĩnh viễn
- [Phase 01]: 01-08: Còn sót và Thùng rác tải song song (Promise.all), kết quả bị bỏ khi đổi server hoặc có lần tải mới hơn; job xong (thành công hay lỗi) tải lại cả hai danh sách
- [Phase 01.1]: Bảng màu tối của UI là hex quy đổi từ oklch cũ, nền tint ok/warn/bad/info riêng cho từng giao diện; kiểm tương phản 4.5:1 bằng ui-lint.test.mjs
- [Phase 01.1]: Nút nguy hiểm đặc và huy hiệu đếm dùng --badge-bad + --on-badge cố định ở cả hai giao diện để chữ trắng luôn đạt 4.5:1
- [Phase 01.1]: Icon mới phải thêm đồng thời vào ICON_NAMES (icons.js) và <symbol> trong index.php; CSS trang mới đặt ở assets/css/*.css (index.php tự nạp bằng glob)
- [Phase 01.1]: refused.jsonl giữ cả refused lẫn error; job-status/calls/collect/_run không ghi nhật ký
- [Phase 01.1]: Khả năng mới của agent khai báo trong FEATURES, dashboard dò bằng hasFeature() thay vì nâng AGENT_MIN
- [Phase 01.1]: Ba trang toàn bộ (Tổng quan, Cảnh báo, Job) vẫn hiện nội dung của server đang chọn cho tới plan 05+; nút chính của trang đặt vào #page-primary
- [Phase 01.1]: Địa chỉ: #p=<trang>[&srv=] cho trang toàn bộ, #srv=<id>&p=<trang> cho trang theo server (router.js); server đang chọn nhớ ở localStorage vps.srv, app xem gần nhất ở vps.lastApp.<srv>
- [Phase 01.1]: Đo RAM bằng memory.stat anon + kernel (không dùng memory.current), lùi về MemoryCurrent có đánh dấu approx
- [Phase 01.1]: Histogram độ trễ 10 bucket mỗi app mỗi phút cho p95 thật; bucket tràn trả 3200 kèm cờ p95_over
- [Phase 01.1]: Luật cảnh báo tắt chỉ lọc ở run_alerts sau alert_conditions nên bật lại không báo bù job cũ; ngưỡng ổ đĩa mặc định 85 (D-02)
- [Phase 01.1]: 01.1-05: bộ giới hạn request dùng chung (3), mọi nút trang toàn bộ đọc server từ data-srv; server mất kết nối giữ số liệu lần cuối
- [Phase 01.1]: Thanh RAM nhận diện agent 0.10.0 bằng sự có mặt của status.ram, không dùng hasFeature (plan truyền { ram } không kèm features)
- [Phase 01.1]: Mô tả đầu trang Website & app ghi trong renderSites vì setTitle của app.js ghi đè sau vps:sub
- [Phase 01.1]: Site chưa quản lý so server_name với domain và aliases của app; kiểm kê tải nền, dùng lại 1 phút
- [Phase 01.1]: Bản chưa build giữ data-p=activate nhưng nhãn Build + kích hoạt; mọi bản khác ngoài bản đang chạy là Rollback
- [Phase 01.1]: 01.1-06: checks tách lỗi SSH (conn false) khỏi lỗi sudo (conn true); server-test trả thêm conn
- [Phase 01.1]: 01.1-06: calls / commands chỉ gửi sau khi status đã tải và hasFeature đúng; mô tả đầu trang qua DESCS (serversDesc) vì setTitle chạy sau vps:sub
- [Phase 01.1]: Plan 01.1-08: mức màu sáu ô chỉ số dùng barLevel (70 / 85) cho CPU, RAM, Swap, Đĩa để khớp thẻ server; Tải theo load1 chia số nhân.
- [Phase 01.1]: Plan 01.1-08: công tắc quy tắc, nút Gửi thử tin nhắn và form cảnh báo dùng server chụp từ data-srv trước await; lưu lỗi thì hoàn công tắc, thành công thì đọc lại trạng thái từ agent mà không vẽ lại thẻ (giữ tiêu điểm bàn phím).
- [Phase 01.1]: Plan 01.1-08: renderMonitorStatus do app.js gọi sau mỗi lần có trạng thái mới; monitor.js đọc ctx.status() nên bảng Dịch vụ và công tắc theo hasFeature (ram, app-1h, alert-rules) lùi về cách cũ trên agent 0.9.0.
- [Phase 01.1]: Plan 01.1-09: bảng lệnh Ctrl K chỉ điều hướng (đổi hash, bấm Làm mới, đặt giao diện), không import post; lint UI-09 cấm style nội tuyến, ngoại lệ có tên chỉ là vùng deployDialog..power của apps.js và vùng deployDialog..appLogs giữ hash 2972ad34
- [Phase 01.1]: Plan 01.1-09: backup.js chụp server lúc bấm (startJob srv mặc định, restoreDialog, backup-push) sửa lỗi restore nhầm server sau await ask; mô tả bốn trang qua DESCS của app.js
- [Phase 01.1]: Bộ chụp ảnh dùng fixture + router php -S, ảnh nằm ngoài repo; test agent đồng hồ đứng yên thay vì đồng hồ máy

### Pending Todos

None yet.

### Blockers/Concerns

- [All phases]: Every live-VPS change except redeploying vpsctl via `install-remote.sh` needs the owner's confirmation, one change at a time; user `bibabibo` is never touched
- [Phase 2]: Env file format per runtime is still open; decide here because Phases 4–7 depend on it
- [Phase 5]: `ppa:ondrej/php` is frozen; v1 PHP work must use an already-installable PHP version (Sury migration is v2 PKG-01, needed before PHP 8.5+ or Ubuntu 24.04)
- [Phases 5, 6, 8]: Research flags (PHP pool/opcache/RAM, Laravel migrations/queue timing, SSR static skew, host-key flow and server_id migration); run research before planning those phases
- [Phases 4–7]: No sample apps exist yet; each runtime phase needs one small fixture app as its validation target
- [Phase 8]: Owner's UX pain points are unspecified; capture hard-to-use spots as todos during Phases 1–7
- [Milestone]: Ubuntu 22.04 standard support ends May 2027 (v2 OS-01); plan the OS upgrade for H1 2027
- [Phase 1, plan-checker override 2026-12-12]: Owner accepted plans after max iterations with 2 open blockers. Executor/verifier must handle them:
  - 01-12: RESOLVED by 01-12 (2026-12-12): `_adopt_spec` passes the loaded spec as `old` to `app_validate` on every clear and restore of `adopt.*`; tests assert ports, rendered vhost and unit are identical before and after (commit c6d1fbc).
  - CORE-05: RESOLVED by 01-04 (2026-12-12): per-app deploy marker covers the whole chain (prepare → local build → upload → activate), proven by unit tests only. Still open for 01-09 step 4: live-test a second deploy during build/upload (see 01-04-SUMMARY "For the 01-09 executor").
  - Open warnings: 01-03 AST gate misses pathlib reads; 01-11 branch A should judge CLEAN-03 on FlashPanel-era items + panel footprint only.
- [Phase 1, owner deferral 2026-12-13]: Owner chose to defer the live-VPS plans 01-09 (paused at Task 2 checkpoint: owner-attended mailchecker deploy/rollback; Task 1 done, vpsctl 0.9.0 live on srv143), 01-10 and 01-11, and to continue with Phase 01.1 (local code only). Phase 1 stays open (10/13 plans) and is not verified until these return; resume with `/gsd-execute-phase 1`.

### Roadmap Evolution

- Phase 01.1 inserted after Phase 1: Làm lại UI theo đặc tả docs/VPS Portal — Đặc tả UI UX.md (giao diện + bố cục bắt buộc)

## Deferred Items

Items acknowledged and deferred at milestone close, most recent first:

| Category | Item | Status | Deferred At | Milestone |
|----------|------|--------|-------------|-----------|
| *(none)* | | | | |

## Session Continuity

Last session: 2026-12-13T07:41:45.374Z
Stopped at: Completed 01.1-10-PLAN.md
Resume file: None
