# Roadmap: DevPortal VPS Portal

## Overview

This milestone turns VPS Portal from a static/Python-only deployer into a multi-runtime panel without giving up its core promise: a deploy never takes a live site down, and the owner can see at a glance whether everything is fine. The journey starts by clearing the last FlashPanel leftovers and hardening the agent (golden tests, one spec loader, guarded config writes, per-app users, locks, memory preflight) while mailchecker keeps working exactly as before. Next come visible wins on mailchecker (deploy history with failures, env editing) and the create-app wizard shell. Runtimes then arrive in order of increasing risk: Node API/worker, PHP (plain PHP and Laravel), Node SSR, and git-managed WordPress. Each runtime ships with its own wizard card and is proven with one small sample app. The milestone ends with multi-server hardening and a UX pass driven by what was hard to use along the way.

Rules that hold for every phase:
- Any change to the live VPS other than redeploying vpsctl via `vps/agent/install-remote.sh` needs the owner's confirmation first, one change at a time. This covers cleanup removals, runtime installs and sample-app deploys.
- Every new app type must keep the old release serving and send an alert when a deploy fails.
- Every new process type gets a memory cap (`MemoryMax`, PHP-FPM `ondemand`, Node heap flag).
- vpsctl stays Python stdlib-only, and the dashboard stays framework-free PHP plus vanilla JS.
- Hard-to-use spots noticed in any phase are captured as todos and fixed in Phase 8 (UX-01).

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order. Phases 0–5 and the UI redesign shipped before GSD was set up; they are recorded as Validated in PROJECT.md and are not renumbered here.

- [ ] **Phase 1: Cleanup and agent foundation** - Remove FlashPanel leftovers and give the agent the shared safety machinery every new app type needs, with no change to existing apps
- [ ] **Phase 01.1: UI redesign per docs spec** (INSERTED) - Visual system, two-group navigation and the five screens from the UI/UX spec, applied to existing features
- [ ] **Phase 2: Deploy history and env editing** - Deploy history with failures, per-deploy logs, rollback from history and safe env editing on the existing mailchecker app
- [ ] **Phase 3: Create-app wizard** - Type cards with agent-served presets and validation, a review step, and JSON kept as "Nâng cao"
- [ ] **Phase 4: Node API and workers** - Node APIs, workers and scheduled tasks with blue/green or graceful restart, memory caps, alerts, and updated CI workflows
- [ ] **Phase 5: PHP apps (plain PHP and Laravel)** - Per-app PHP-FPM pools with safe releases, then Laravel with migrations behind a backup, queue worker and scheduler
- [ ] **Phase 6: Node SSR (Next.js and Nuxt)** - CI-built SSR artifacts that are checked before deploy, warm-up-tolerant switches, memory-aware overlap, and build-time env labels
- [ ] **Phase 7: WordPress (git-managed)** - WordPress sites whose theme and plugins deploy as releases, with pinned core, shared uploads, and WP-Cron run by a timer
- [ ] **Phase 8: Multi-server hardening and UX pass** - Stable server ids, host-key trust, server name in every destructive dialog, agent-version banner, and fixes for collected UX issues

## Phase Details

### Phase 1: Cleanup and agent foundation
**Goal**: The lab VPS has no FlashPanel leftovers, and the agent has the shared safety machinery every new app type will rely on. mailchecker keeps deploying, activating and rolling back exactly as before.
**Depends on**: Nothing
**Requirements**: CLEAN-01, CLEAN-02, CLEAN-03, CORE-01, CORE-02, CORE-03, CORE-04, CORE-05, CORE-06, CORE-07, CORE-08
**Success Criteria** (what must be TRUE):
  1. Owner removes the old `mail-checker-api` unit, the old mailchecker source dir and the `baktest` backups from the panel. Each removal comes after a confirm dialog that lists what is removed. mailchecker.dqlab.org keeps serving, inventory shows no FlashPanel-era leftovers, and PROJECT.md marks the migration done
  2. mailchecker deploys, activates and rolls back exactly as before the refactor. Golden tests (rendered vhost/unit, DRYRUN activate/prepare logs) and the existing unit checks pass, every spec loads through one loader that upgrades old specs in memory, and saving a spec newer than the agent is refused
  3. A deliberately broken nginx or php-fpm config is caught by `nginx -t` / `php-fpm -t`, the previous file is restored, and services are reloaded, never restarted. Commands that run repo code run as the app's own user with a memory cap, never as root
  4. Starting a second deploy of the same app, or a second heavy job, shows "another operation is running". An activation with too little free memory or disk is refused with a clear message, and the old release keeps serving
  5. The dashboard shows each server's agent version and supported app types, and hides types that agent does not support. A multi-step deploy started on one server sends every step to that server, even if the owner switches servers mid-deploy
**Plans**: 10/13 plans executed

Plans:
**Wave 1**
- [x] 01-01-PLAN.md — Golden tests chốt hành vi hiện tại (render vhost/unit, DRY activate/prepare) từ mã chưa sửa (CORE-01)
- [x] 01-02-PLAN.md — Dashboard: giữ server id suốt chuỗi deploy, hiện phiên bản agent + loại app, ẩn loại không hỗ trợ (CORE-08, CORE-07 UI)

**Wave 2** *(blocked on Wave 1 completion)*
- [x] 01-03-PLAN.md — Spec loader một chỗ (schema 2, nâng cấp trong bộ nhớ, từ chối spec mới hơn), `version` trả schema/types (CORE-02, CORE-07)

**Wave 3** *(blocked on Wave 2 completion)*
- [x] 01-04-PLAN.md — Khoá flock: một việc nặng + một job mỗi app, CI kiểm tra khoá trước khi ghi upload (CORE-05)

**Wave 4** *(blocked on Wave 3 completion)*
- [x] 01-05-PLAN.md — ConfigTxn: ghi → `nginx -t`/`php-fpm -t` → khôi phục khi lỗi → chỉ reload (CORE-03)

**Wave 5** *(blocked on Wave 4 completion)*
- [x] 01-06-PLAN.md — `run_capped` chạy mã repo bằng user app có MemoryMax; git không chạy bằng root trên repo do app kiểm soát (repo.git cứng hoá, fallback adopt qua bundle) (CORE-04)

**Wave 6** *(blocked on Wave 5 completion)*
- [x] 01-07-PLAN.md — Agent: phát hiện đồ còn sót theo quy tắc chung D-04 + rule gán app, guard không gắn cờ, chặn khi đang dùng, thùng rác cho backup (CLEAN-01, CLEAN-02)

**Wave 7** *(blocked on Wave 6 completion)*
- [x] 01-12-PLAN.md — Agent: gỡ unit/thư mục/vhost vào thùng rác (vhost qua ConfigTxn), khôi phục, "Xoá ngay" chỉ khi thùng rác hết chỗ + agent kiểm lại tên gõ, tự xoá sau 7 ngày (CLEAN-01, CLEAN-02)

**Wave 8** *(blocked on Wave 7 completion)*
- [x] 01-13-PLAN.md — Kiểm tra RAM/đĩa trước khi kích hoạt và trước prepare theo công thức chủ máy đã duyệt (CORE-06)
- [x] 01-08-PLAN.md — Dashboard: mục "Còn sót" và "Thùng rác" trong Kiểm kê, xác nhận có danh sách ảnh hưởng, "Xoá ngay" phải gõ tên (CLEAN-01, CLEAN-02)

**Wave 9** *(blocked on Wave 8 completion)*
- [ ] 01-09-PLAN.md — Cập nhật vpsctl lên VPS, chủ máy cùng xem deploy/rollback mailchecker, gỡ unit `mail-checker-api` (CLEAN-01, xác nhận live)

**Wave 10** *(blocked on Wave 9 completion)*
- [ ] 01-10-PLAN.md — Gỡ thư mục mailchecker cũ (~900 MB) sau quyết định của chủ máy (CLEAN-02)

**Wave 11** *(blocked on Wave 10 completion)*
- [ ] 01-11-PLAN.md — Gỡ backup `baktest`, kiểm tra không còn đồ sót, PROJECT.md ghi đã chuyển xong (CLEAN-02, CLEAN-03)
**VPS changes**: Each cleanup removal (unit, source dir, `baktest` backups) needs the owner's explicit confirmation. Redeploying vpsctl via `install-remote.sh` is pre-approved.

### Phase 01.1: UI redesign per docs spec (INSERTED)
**Goal**: The dashboard follows `docs/VPS Portal — Đặc tả UI UX.md`: its visual system, the two-group navigation (all servers / selected server), and the layout of the five screens, applied to every feature that already exists. The small additions the screens need (agent call log, RAM by component, alert rule toggles, Ctrl K) come with it.
**Depends on**: Phase 1
**Requirements**: UI-01, UI-02, UI-03, UI-04, UI-05, UI-06, UI-07, UI-08, UI-09, UI-10, AGLOG-01, MON-01, MON-02
**Success Criteria** (what must be TRUE):
  1. Every page uses the spec's tokens (neutral page, white surfaces, one blue action colour, dark menu, Inter + JetBrains Mono served locally), buttons, icons and table style. Status is always icon + label. Dark mode still works
  2. The menu splits into "Toàn bộ" (Tổng quan, Máy chủ, Cảnh báo, Job) and "Server đang chọn" (switcher + Website & app, Git & deploy, Giám sát, Dịch vụ, Cài phần mềm, Backup, Bảo mật & kiểm kê). Tổng quan shows one card per server (CPU/RAM/disk bars, app count, agent version, SSH latency; a disconnected server is dimmed with "lần cuối …"), a cross-server "Cần chú ý" list sorted by severity, apps on all servers and recent jobs
  3. Máy chủ & kết nối shows the command-path strip, the server table, connection details with the 4 checks, and the agent allowlist by group. The agent call log lists recent calls with OK / TỪ CHỐI and a reason for refusals
  4. Website & app shows the server RAM bar split by component, search + type filters, the app table per spec, and unmanaged sites from inventory with "Nhận quản lý" (existing adopt). The app page has the spec's header, tabs (Deploy · Tổng quan · Biến môi trường · Log · Domain & SSL · Cài đặt) and right-hand Git / deploy key / push-to-deploy column, using features that exist today
  5. Giám sát has range buttons, 6 KPI tiles, CPU/load and RAM-by-cgroup charts, the services table, the app 1-hour table and alert rules with on/off switches and "Gửi thử tin nhắn". Ctrl K opens a palette that jumps to any screen, server or app. Pages not drawn in the spec (Dịch vụ, Cài phần mềm, Backup, Bảo mật & kiểm kê, Job) use the same system
**Plans**: 10/11 plans executed

Plans:
**Wave 1**
- [x] 01.1-01-PLAN.md — Hệ thống thiết kế: token theo đặc tả, font Inter + JetBrains Mono chạy cục bộ, sprite icon SVG, tag() icon + nhãn, nút 40/36px, lint chặn màu/cỡ chữ/dữ liệu mẫu (UI-01, UI-09, UI-10)
- [x] 01.1-02-PLAN.md — Agent 0.10.0: nhật ký lệnh (kể cả bị từ chối), danh sách lệnh theo nhóm, `features` để dashboard dò khả năng (AGLOG-01)

**Wave 2** *(blocked on Wave 1 completion)*
- [x] 01.1-03-PLAN.md — Khung trang và router: menu hai nhóm Toàn bộ / Server đang chọn, chuyển server, đầu trang chung, link cũ vẫn chạy, menu gập dưới 820px (UI-02)
- [x] 01.1-04-PLAN.md — Agent giám sát: RAM theo thành phần (cgroup), số liệu app 1 giờ với p95, dịch vụ khởi động lại 24h, công tắc quy tắc cảnh báo, ngưỡng đĩa mặc định 85 (MON-01, MON-02)

**Wave 3** *(blocked on Wave 2 completion)*
- [x] 01.1-05-PLAN.md — Tổng quan toàn bộ server: thẻ từng server, "Cần chú ý" liên server, app mọi server, job gần đây; trang Cảnh báo và Job (UI-03, UI-09, UI-10)
- [x] 01.1-07-PLAN.md — Website & app (thanh RAM theo app, lọc, site chưa quản lý) và trang app với các tab theo đặc tả; chuỗi deploy giữ nguyên (UI-05, UI-06, MON-01, UI-10)

**Wave 4** *(blocked on Wave 3 completion)*
- [x] 01.1-06-PLAN.md — Máy chủ & kết nối: dải đường đi lệnh, bảng server, chi tiết kết nối + 4 kiểm tra, allowlist theo nhóm, nhật ký lệnh (UI-04, AGLOG-01, UI-10)

**Wave 5** *(blocked on Wave 4 completion)*
- [x] 01.1-08-PLAN.md — Giám sát: ô KPI, biểu đồ CPU/load và RAM theo thành phần, bảng dịch vụ, bảng app 1 giờ, công tắc quy tắc cảnh báo + "Gửi thử tin nhắn" (UI-07, MON-01, MON-02, UI-10)

**Wave 6** *(blocked on Wave 5 completion)*
- [x] 01.1-09-PLAN.md — Bảng lệnh Ctrl K và các trang còn lại (Dịch vụ, Cài phần mềm, Backup, Bảo mật & kiểm kê) cùng hệ thống, bỏ hết style inline (UI-08, UI-02, UI-09, UI-10)

**Wave 7** *(blocked on Wave 6 completion)*
- [x] 01.1-10-PLAN.md — Bộ chụp màn hình từ dữ liệu giả (3 độ rộng × 2 giao diện), cổng kiểm tra đầy đủ, cập nhật phạm vi PROJECT.md (UI-01, UI-10)

**Wave 8** *(blocked on Wave 7 completion)*
- [ ] 01.1-11-PLAN.md — Chủ máy cùng xem: cập nhật vpsctl 0.10.0 lên srv143 sau cổng xanh, so sánh trước/sau; duyệt giao diện hai chế độ và bảng màu tối D-09 (UI-01, AGLOG-01, MON-01, MON-02)
**UI hint**: yes
**Note**: Layout and visuals are mandatory; data in the spec mock-up (staging-02, build-03, shop-demo…) is illustrative. Features in the spec that need new backend behaviour are placed in later phases: app on/off with service auto start/stop (APP-01) and the live deploy stepper with "Hủy và giữ bản cũ" (DEPL-04, DEPL-05) in Phase 2; the 4-step add-server wizard (SRV-01) in Phase 8. Screens show those controls only once their phase lands. "Build frontend on the VPS" in the spec conflicts with Out of Scope and is not built; "Terminal" means copying the SSH command, not a web terminal.

### Phase 2: Deploy history and env editing
**Goal**: On the existing mailchecker app, the owner can see every deploy (failures included), open any deploy's log, roll back from history, and edit environment variables without SSH and without risk to the live site.
**Depends on**: Phase 1
**Requirements**: DEPL-01, DEPL-02, DEPL-03, DEPL-04, DEPL-05, ENV-01, ENV-02, ENV-03, APP-01
**Success Criteria** (what must be TRUE):
  1. The app's deploy history lists successful and failed deploys, each with commit, trigger, start time, duration, result and release id
  2. Owner opens the full log of any past deploy from the history, even after many other jobs have run since
  3. Owner rolls back to a previous release from the history through a confirm dialog. For an app whose spec declares migrations, the dialog states that the database is not rolled back
  4. The env tab shows variables masked by default and reveals one at a time. Adding, editing and deleting write the file atomically with mode 0640, and no value ever appears in a job log
  5. "Save" only stores changes. "Save and apply" re-activates the current release through blue/green + health check, and a failing health check leaves the old release serving
  6. A running deploy shows each step (done / running / waiting, with duration) and a live log; "Hủy và giữ bản cũ" stops it and the old release keeps serving
  7. Owner turns an app off/on from Website & app; before turning on, the panel shows the estimated RAM and whether it fits. Turning on starts the services the app needs; turning off stops services no other app uses, never touching services the live mailchecker needs
**Plans**: TBD
**UI hint**: yes
**Note**: Decide the env file format for each runtime here (open research question). Phases 4–7 rely on it. mailchecker has no migrations, so the migration warning in criterion 3 is checked with a test spec here and on a real app in Phase 5.

### Phase 3: Create-app wizard
**Goal**: The owner creates an app by picking a type card and filling a few fields, with presets and validation coming from the agent. Later phases then only add a preset per new type. JSON stays available as an advanced path.
**Depends on**: Phase 1
**Requirements**: WIZ-01, WIZ-02, WIZ-03, WIZ-04, WIZ-05, WIZ-06, WIZ-07
**Success Criteria** (what must be TRUE):
  1. Owner creates a static or Python app by choosing a type card and filling 2–5 fields, without writing JSON. The fields come prefilled with agent-served presets (memory limit, health path, start command, shared paths, runtime version), and the dashboard JS holds no per-type knowledge
  2. Invalid input is rejected by the agent, and the error appears next to the field in Vietnamese. The same input entered as JSON under "Nâng cao" is rejected by the same validation
  3. Before anything is created, a review step lists everything that will be created (user, dirs, units, pool, vhost, DB, ports)
  4. Only runtimes installed on the selected server can be chosen. A missing runtime offers the existing install job
  5. A creation that fails halfway can be cleaned up or resumed from the panel, and nothing half-created serves traffic
**Plans**: TBD
**UI hint**: yes

### Phase 4: Node API and workers
**Goal**: The owner runs Node APIs, background workers and scheduled tasks with the same safe deploy, memory caps and alerts as existing apps, and builds them with up-to-date generated CI workflows.
**Depends on**: Phase 2, Phase 3
**Requirements**: NODE-01, NODE-02, NODE-03, NODE-04, NODE-05, CI-01
**Success Criteria** (what must be TRUE):
  1. Owner creates a sample Node API from its wizard card and picks Node 24 (26 allowed, 22 shown with an EOL warning). A push deploys it behind nginx with blue/green + health check, and a failing release leaves the old one serving
  2. A sample Node worker with no HTTP port deploys by stopping the old process gracefully and then starting the new one. It counts as healthy only after staying active N seconds without restarts
  3. An app's background workers and systemd-timer scheduled tasks run next to its web part and restart on deploy and on rollback. A crashing worker or failing timer raises an alert, just like a failing web app
  4. Every Node process runs with a memory cap and a heap limit. Deleting a Node app removes its units, timers, vhost and, if chosen, its DB
  5. Generated GitHub Actions workflows, including the one for mailchecker, use `actions/checkout@v7`, `actions/setup-node@v7` and Node 24, and the generator picks build steps by app type
**Plans**: TBD
**VPS changes**: Installing Node majors under `/opt/node` (plus `libatomic1` if Node 25+ is used) and deploying the sample apps on the live VPS need owner confirmation.
**Note**: This phase builds the generic `workers[]` / `schedule[]` component model that Laravel (Phase 5) and WordPress (Phase 7) reuse. CI-01 sets up the per-type build-step structure here and ships the Node step. The PHP/Laravel, SSR and WordPress steps are exercised end-to-end in Phases 5–7 (LARA-02, SSR-04, WP-01).

### Phase 5: PHP apps (plain PHP and Laravel)
**Goal**: The owner runs plain PHP and Laravel apps, each with its own PHP-FPM pool and safe releases. Laravel migrations run behind an automatic backup, and the queue worker and scheduler never run stale code.
**Depends on**: Phase 4
**Requirements**: PHP-01, PHP-02, PHP-03, PHP-04, PHP-05, LARA-01, LARA-02, LARA-03, LARA-04, LARA-05, LARA-06
**Success Criteria** (what must be TRUE):
  1. Owner deploys a sample plain PHP app from git with its own PHP-FPM pool (ondemand, unix socket, own user, memory limits) on a chosen installed PHP version. Deleting it removes its pool, vhost, user and, if chosen, its DB
  2. Each PHP release is health-checked before traffic switches, and the old release keeps serving on failure. Right after a switch the new code is served (no stale opcache), and no other app's pool is reloaded
  3. Writable dirs live in `shared/` and survive deploys, and a PHP file dropped into an upload dir is not executed
  4. Owner creates a sample Laravel app with `APP_KEY` generated once and `.env` / `storage/` shared. A deploy installs vendor (CI artifact preferred, capped on-server fallback), runs `storage:link` and `optimize`, runs `migrate --force` only after an automatic DB backup, and switches only after `/up` passes
  5. The Laravel queue worker restarts after every switch and rollback, and `schedule:run` fires every minute from exactly one systemd timer. Backups include the DB and `storage/app`, with a size guard and cache/log excludes
**Plans**: TBD
**Research flag**: Needs a spike before planning. PHP pool: canary/loopback health check before the switch, shared vs per-app FPM master, opcache behaviour with release swaps (`$realpath_root`, `validate_timestamps`), and RAM with several pools (measure RSS). Laravel: migration safety (expand/contract, pre-migrate dump), backup sizing, queue stop timing.
**VPS changes**: PHP extension installs, the composer phar, pool files and sample apps on the live VPS need owner confirmation. PHP still comes from the frozen `ppa:ondrej/php` (moving to Sury is v2 PKG-01), so use a PHP version that is already installable there.
**Note**: Merged from the research's separate PHP-pool and Laravel phases to match coarse granularity. Plans should deliver the plain PHP pool first and the Laravel preset on top of it. If the owner prefers a checkpoint between them, split the phase with `/gsd-phase`.

### Phase 6: Node SSR (Next.js and Nuxt)
**Goal**: The owner deploys CI-built Next.js and Nuxt apps with zero-downtime switches that hold up under warm-up, low memory and static-asset skew, and the env UI is honest about build-time variables.
**Depends on**: Phase 2, Phase 4
**Requirements**: SSR-01, SSR-02, SSR-03, SSR-04, ENV-04
**Success Criteria** (what must be TRUE):
  1. Owner deploys a sample Next.js (standalone) app and a sample Nuxt (node-server) app built in CI. The agent refuses an artifact that is missing `server.js` / `.output`, static assets or `public`
  2. The generated CI workflow assembles the artifact correctly (standalone + `public` + `.next/static`, no `.env*`) and keeps the Server Actions key and `deploymentId` stable across releases
  3. Switches use a warm-up-tolerant health check, and a page opened before a deploy still loads its static chunks after it
  4. Memory preflight counts both releases running during the switch, and when memory is short the owner can choose "stop old first"
  5. Build-time variables (e.g. `NEXT_PUBLIC_*`) are marked "needs rebuild" in the env UI, which does not present "Save and apply" as enough for them
**Plans**: TBD
**Research flag**: Needs a spike before planning. Static-chunk skew across blue/green (two-release test), Next/Nuxt memory while both releases overlap on 2 GB, and `HOSTNAME=127.0.0.1` / `node server.js` startup.
**VPS changes**: Deploying the sample SSR apps on the live VPS needs owner confirmation.
**Note**: This phase has no technical dependency on Phase 5, so it can swap order with Phase 5 if an SSR app is needed first.

### Phase 7: WordPress (git-managed)
**Goal**: The owner runs a git-managed WordPress site whose theme and plugins deploy as releases with rollback like any other app. The deploy pins core, and uploads and config are shared and protected.
**Depends on**: Phase 5
**Requirements**: WP-01, WP-02, WP-03, WP-04
**Success Criteria** (what must be TRUE):
  1. Owner creates a sample git-managed WordPress site from its wizard card. Theme and plugins from the repo deploy as releases and roll back like other apps
  2. The deploy installs and pins WordPress core with wp-cli running as the app user. `wp-config.php` and `wp-content/uploads` are shared across releases, and admin-side file edits and updates are disabled
  3. WP-Cron is disabled inside WordPress and runs from a systemd timer instead
  4. Backups include the DB and uploads, and a PHP file placed in uploads is not executed
**Plans**: TBD
**Research flag**: The owner has chosen the git-managed release model (not in-place; classic in-place mode is v2 WP-05). Still to confirm: core pinning and the shared `wp-content/uploads` across release swaps on the per-app PHP pool from Phase 5.
**VPS changes**: Installing the wp-cli phar and deploying the sample site on the live VPS need owner confirmation.

### Phase 8: Multi-server hardening and UX pass
**Goal**: Working with 2–3 servers is unambiguous and safe: every action lands on the intended, trusted server running a compatible agent. The hard-to-use spots found while building the sample apps are fixed.
**Depends on**: Phase 6, Phase 7
**Requirements**: MULTI-01, MULTI-02, MULTI-03, MULTI-04, SRV-01, UX-01
**Success Criteria** (what must be TRUE):
  1. Each server has a stable id used for local state, known_hosts, backups and job tracking. Every action carries it, and the dashboard rejects any response that comes from a different server
  2. Adding a server requires confirming its host key fingerprint, and a changed host key blocks every action on that server until the owner confirms
  3. Every confirm dialog for a destructive action shows the server name
  4. A server whose agent is older than the dashboard expects shows a banner with the update command
  5. "Thêm server" runs the spec's 4 steps (address → pin host key → install agent once with temporary root, step-by-step log → reconnect as panel@), touching nothing already running on that server
  6. The hard-to-use spots collected while building and using the sample apps in Phases 1–7 are listed in one place and fixed in this pass
**Plans**: TBD
**UI hint**: yes
**Research flag**: Host-key confirmation flow, and migrating existing local state (state dirs, known_hosts, backups, job ids) to the new `server_id`.

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Cleanup and agent foundation | 10/13 | In Progress | - |
| 2. Deploy history and env editing | 0/TBD | Not started | - |
| 3. Create-app wizard | 0/TBD | Not started | - |
| 4. Node API and workers | 0/TBD | Not started | - |
| 5. PHP apps (plain PHP and Laravel) | 0/TBD | Not started | - |
| 6. Node SSR (Next.js and Nuxt) | 0/TBD | Not started | - |
| 7. WordPress (git-managed) | 0/TBD | Not started | - |
| 8. Multi-server hardening and UX pass | 0/TBD | Not started | - |
