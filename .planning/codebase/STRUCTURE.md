---
last_mapped_commit: c72fa98d54d37546919c284a5e28f013f5dcb399
last_mapped_at: 2026-12-12
---
# Codebase Structure

**Analysis Date:** 2026-12-11

## Directory Layout

```
devportal/                          # repository root (git, branch main)
├── wsl/                            # WSL Dev Portal (local dev environment panel)
│   ├── index.php                   # web entry: ?part= reads, ?act= writes
│   ├── collector.php               # CLI entry: metrics, alerts, health, auto-backup (timer)
│   ├── devctl                      # root helper (bash), installed to /usr/local/bin/devctl
│   ├── du.php                      # disk-usage helper entry
│   ├── nginx-validate.pl           # validates nginx config snippets for devctl
│   ├── install.sh                  # installer (devctl, sudoers, nginx site, timers)
│   ├── lib/                        # PHP modules (procedural, loaded by entry scripts)
│   ├── assets/
│   │   ├── app.css                 # styles
│   │   ├── js/                     # ES modules: app.js entry + feature modules + core.js
│   │   ├── vendor/                 # uPlot (JS, CSS, LICENSE), vendored
│   │   └── img/                    # favicons, logo, PWA icons
│   ├── nginx/01-devportal-log.conf # nginx snippet (log format) shipped with the portal
│   ├── systemd/                    # devportal-collector .service and .timer templates
│   ├── tests/                      # unit.php, unit-devtools.php, smoke.sh
│   ├── site.webmanifest            # PWA manifest
│   ├── Instructions.md             # environment decisions and tuning notes (Vietnamese)
│   ├── PLAN-dashboard.md           # plan: history, alerts, new monitors (Vietnamese)
│   ├── yeucau.md                   # requirements and context notes (Vietnamese)
│   └── .gitignore
├── vps/                            # VPS Portal (remote VPS management)
│   ├── PLAN.md                     # phased plan, decisions, progress log (Vietnamese)
│   ├── install.sh                  # installs the local dashboard (vps.localhost)
│   ├── agent/                      # files that go onto the VPS
│   │   ├── vpsctl                  # privileged Python 3.10 helper (~3,760 lines)
│   │   ├── bootstrap.sh            # root-run setup: user panel, sudoers, vpsctl
│   │   └── install-remote.sh       # run from workstation: key, upload, bootstrap, test
│   └── dashboard/                  # local PHP dashboard
│       ├── index.php               # web entry: ?part= reads, ?act= writes
│       ├── lib/                    # bootstrap, transport (SSH), build (local jobs), ci (GitHub Actions)
│       ├── bin/build-local.sh      # clones repo at a SHA, builds frontend, emits tar.gz
│       ├── assets/
│       │   ├── app.css, vps.css    # styles
│       │   ├── js/                 # app.js entry + monitor, manage, apps, backup, core
│       │   └── vendor/             # uPlot (JS, CSS, LICENSE), vendored
│       └── tests/                  # unit.php, fake-ssh (test double for ssh)
├── .git/                           # git metadata (not part of the app)
└── .planning/codebase/             # generated codebase analysis documents (this folder)
```

## Directory Purposes

**`wsl/lib/`:**
- Purpose: Server-side PHP modules for the WSL portal. Each file groups one feature area.
- Contains: functions and constants, no classes.
- Key files:
  - `bootstrap.php`: constants (`MYSQL_*`, `REDIS_*`, `SITE_TLD`, `PHP_VERSIONS`, `SETTINGS_SCHEMA`, `RE_*`), `out()`, `fail()`, `sh()`, `devctl()`, `settings()`, job starters.
  - `probes.php`: services, ports, MySQL, Redis, PHP runtimes, Node, logs, system info.
  - `actions.php`: `handleAct()` routing of all `?act=` writes.
  - `store.php`: SQLite metrics store and rollups.
  - `sitemon.php`: per-site health, Laravel log and failed-job checks, nginx access counts.
  - `alerts.php`: alert rules, evaluation, toasts, history.
  - `nginx.php`, `hosts.php`, `projects.php`, `laravel.php`, `workspace.php`, `dbtools.php`, `diskusage.php`, `procs.php`: feature areas named after their domain.

**`wsl/assets/js/`:**
- Purpose: Browser code, native ES modules, no bundler.
- Contains: one module per tab, plus `core.js` (helpers) and `app.js` (entry and routing).
- Key files: `app.js` (entry), `core.js` (shared `$`, `esc`, `fmtBytes`, fetch helpers), `dashboard.js`, `procs.js`, `projects.js`, `nginx.js`, `laravel.js`, `db.js`, `disk.js`, `alerts.js`, `settings.js`.

**`vps/agent/`:**
- Purpose: Everything installed on the VPS. Nothing here runs on the workstation except `install-remote.sh`.
- Contains: `vpsctl` (command table near the end of the file, line ~3712), `bootstrap.sh`, `install-remote.sh`.

**`vps/dashboard/lib/`:**
- Purpose: Local PHP modules for the VPS dashboard.
- Key files: `bootstrap.php` (constants, data dir, token, `out()`/`fail()`, `writeAtomic()`), `transport.php` (SSH ControlMaster, argv assembly, `vpsctl()`), `build.php` (local build job status and backup pulls), `ci.php` (workflow generation and key lifecycle).
- Note: `vps/PLAN.md` §9 lists `servers.php`, `apps.php`, `deploy.php`, `metrics.php` as planned. They do not exist yet; logic currently lives in `vps/dashboard/index.php` and the other lib files.

**`vps/dashboard/bin/`:**
- Purpose: Local build script invoked through `systemd-run --user`.
- Key files: `build-local.sh`.

**`*/assets/vendor/`:**
- Purpose: Third-party code kept as-is with its license.
- Contains: `uPlot.esm.js`, `uPlot.min.css`, `uPlot.LICENSE` (identical file set in both portals).

**`wsl/systemd/`:**
- Purpose: Unit templates. `install.sh` replaces `@USER@` and `@DIR@` before installing into `/etc/systemd/system/`.

**`wsl/nginx/`:**
- Purpose: nginx snippet installed into the system nginx configuration by `wsl/install.sh`.

**`*/tests/`:**
- Purpose: Tests run from the command line. `wsl/tests/smoke.sh` for the running system; `unit.php` for PHP unit checks; `vps/dashboard/tests/fake-ssh` replaces `ssh` in tests by running the local `vpsctl` with `VPSPORTAL_SSH`.
- Run: `php vps/dashboard/tests/unit.php` (63 checks per the latest entry in `vps/PLAN.md` §12); `php wsl/tests/unit.php`.

**`.planning/codebase/`:**
- Purpose: Output of the codebase mapper (this document set).
- Generated: Yes. Committed: decided by the project owner (not ignored by the repo as of this analysis).

## Key File Locations

**Entry Points:**
- `wsl/index.php`: WSL web dashboard (requires `lib/bootstrap.php` and 13 more modules).
- `wsl/collector.php`: WSL metrics collector (CLI only; returns 404 for web requests).
- `wsl/devctl`: privileged WSL helper.
- `vps/dashboard/index.php`: VPS web dashboard.
- `vps/agent/vpsctl`: VPS privileged helper (`main()` at the end of the file).
- `vps/agent/bootstrap.sh`: VPS first-time setup.
- `vps/agent/install-remote.sh`: workstation-side installer for the VPS agent.

**Configuration:**
- `wsl/lib/bootstrap.php`: hard-coded configuration constants (edit here, per its header comment).
- `/etc/devportal.conf` (on the system, read by `wsl/devctl`): `DEV_USER`, `DEV_HOME`, `SITES_DIR`.
- `~/.devportal/settings.json`: user settings written by the UI.
- `~/.vpsportal/`: VPS dashboard data (SSH key, `known_hosts`, server list, token, status cache). Override with `VPSPORTAL_DATA`.
- `vps/dashboard/lib/bootstrap.php`: VPS dashboard constants (`PORTAL_HOST`, `VPSCTL`, `PANEL_USER`, `RE_*`, `SVC_ACTIONS`).
- `vps/agent/vpsctl` top constants: `WATCH_UNITS`, `LOG_FILES`, `PHP_VERSIONS`, `PORT_FIRST = 8100`, `APPS_ROOT = /srv/apps`.

**Core Logic:**
- `wsl/lib/actions.php`, `wsl/lib/probes.php`, `wsl/lib/store.php`, `wsl/lib/alerts.php`: WSL behavior.
- `vps/dashboard/lib/transport.php`: all SSH traffic from the VPS dashboard.
- `vps/agent/vpsctl` sections (search for these headings in comments and function names): inventory (`cmd_inventory`, `nginx_sites`), services (`cmd_svc`), logs (`cmd_logs`), jobs (`JOB_KINDS`, `cmd__run`), apps (`app_validate`, `job_app_prepare`, `job_app_activate`, `render_vhost`, `render_unit`), CI (`cmd_ci`), backups (`cmd_backups`, `cmd_backup_get`, `cmd_backup_put`), SSH hardening (`job_ssh_harden`), FlashPanel removal (`job_flashpanel_remove`).

**Testing:**
- `wsl/tests/unit.php`, `wsl/tests/unit-devtools.php`, `wsl/tests/smoke.sh`.
- `vps/dashboard/tests/unit.php`, `vps/dashboard/tests/fake-ssh`.

## Naming Conventions

**Files:**
- PHP modules: lowercase single word, feature name: `probes.php`, `diskusage.php`, `sitemon.php`. No namespaces or PSR-4 layout.
- Entry scripts: `index.php`, `collector.php`, `install.sh`, `install-remote.sh`, `bootstrap.sh`.
- Privileged helpers: no extension (`devctl`, `vpsctl`), executable, installed to `/usr/local/bin/`.
- JS modules: lowercase single word, one per tab or domain: `procs.js`, `nginx.js`, `backup.js`.
- Docs in the repo: uppercase plan names (`PLAN.md`, `PLAN-dashboard.md`, `Instructions.md`, `yeucau.md`). Planning docs are written in Vietnamese; code comments and UI strings are Vietnamese; identifiers are English.

**Directories:**
- Lowercase, one word: `lib`, `assets`, `tests`, `systemd`, `nginx`, `agent`, `dashboard`, `bin`.

**PHP identifiers:**
- Constants: `UPPER_SNAKE_CASE`; regex constants prefixed `RE_` (`RE_SITE_NEW`, `RE_SRV_ID`, `RE_JOB_ID`). Constant names of the VPS dashboard match those of the WSL dashboard where the concept is shared.
- Functions: `camelCase` (`fmtBytes` in JS, `storeLatest`, `vpsctl`, `needServer`).
- Output helpers: `out()` and `fail()` in each `bootstrap.php`.

**Python identifiers (`vpsctl`):**
- Commands: `cmd_<name>` functions, exposed in `COMMANDS` with a kebab-case key (`job-start` -> `cmd_job_start`, `app-get` -> `cmd_app_get`).
- Job functions: `job_<name>` with `snake_case`, registered in `JOB_KINDS`.
- Constants: `UPPER_SNAKE_CASE`; compiled regex in `RE_*`.
- Helpers: `read()`, `run()`, `sh()`, `write_file()`, `as_user()`.

**Remote state paths (VPS):**
- `/var/lib/vpsctl/apps/<app>.json`, `/var/lib/vpsctl/jobs/`, `/var/lib/vpsctl/backup/`, `/var/lib/vpsctl/keys/`.
- `/srv/apps/<app>/{repo.git, releases/<YYYYMMDD-HHMMSS>-<sha7>, shared/, run/, current}`.
- Systemd: `app-<app>.slice`, `app-<app>@<release>.service`, `vpsctl-job-<id>` transient units.
- App names: `^[a-z][a-z0-9-]{1,30}$`. Release ids: `^\d{8}-\d{6}-[0-9a-f]{7}$`.

**Local identifiers:**
- Local dashboard ids: server id `^[a-z0-9][a-z0-9-]{0,30}$` (`RE_SRV_ID`). Job id `^\d{8}-\d{6}-[0-9a-f]{4}$` (`RE_JOB_ID`); local build id `l-<12 hex>` (`RE_LJOB`).

## Where to Add New Code

**New WSL feature (dashboard tab with data + actions):**
- PHP probe or logic: new `wsl/lib/<feature>.php` with functions; add `require __DIR__ . '/lib/<feature>.php';` to `wsl/index.php` (and to `wsl/collector.php` if the collector needs it).
- Read endpoint: add a `case` in the `switch ($part)` of `wsl/index.php`.
- Write action: add a case to `handleAct()` in `wsl/lib/actions.php`. If it needs root, add a case to `wsl/devctl` and validate there.
- UI: `wsl/assets/js/<feature>.js`, imported from `wsl/assets/js/app.js`; styles in `wsl/assets/app.css`.
- Tests: `wsl/tests/unit.php` or `wsl/tests/unit-devtools.php`.

**New VPS remote command (anything that touches the VPS):**
- Implementation: add `def cmd_<name>(args)` in `vps/agent/vpsctl`, validate every argument with `_one_of`/`_none` or `RE_*`, and register it in `COMMANDS` (near line 3712). Long work: add `job_<name>` and register it with `JOB_KINDS.update({...})`.
- Dashboard call: add a `case` in `vps/dashboard/index.php` (`?part=` for reads, `?act=` for writes) that uses `needServer()`/`needApp()`/`needRel()` and calls `vpsctl($s, [...], timeout)`.
- Tests: add checks in `vps/dashboard/tests/unit.php` (they run the real `vpsctl` through `fake-ssh` with `VPSCTL_STATE` set to a temp directory and `VPSCTL_DRYRUN=1` where needed).
- UI: `vps/dashboard/assets/js/manage.js` (services, logs, audit, inventory, job console), `apps.js` (apps), `backup.js` (backups), `monitor.js` (server status). Add to the module that owns the feature; new tabs need an entry in `vps/dashboard/index.php` and `app.js`.

**New VPS dashboard library code:**
- Helpers that are not SSH: `vps/dashboard/lib/<feature>.php`, required from `vps/dashboard/index.php`.
- Follow the existing split: transport calls go through `transport.php`; local build and backup logic through `build.php`; CI through `ci.php`.

**New VPS app type or template:**
- Add to `app_validate()` and the render functions (`render_vhost`, `render_unit`) in `vps/agent/vpsctl`. Update `vps/PLAN.md` section 4 when the app schema changes.

**Shared frontend helpers:**
- Edit both `wsl/assets/js/core.js` and `vps/dashboard/assets/js/core.js` to keep them identical. Do not add a third copy.

**Utilities:**
- PHP: in the `lib/bootstrap.php` of the portal that needs them. Do not create a second bootstrap.
- Python: inside `vps/agent/vpsctl` (it is a single file by design, installed as one file).
- Shell: `vps/agent/bootstrap.sh` (VPS setup) or `vps/agent/install-remote.sh` (workstation).

**Documentation for a new phase:**
- Update `vps/PLAN.md` section 12 (Tiến độ) for VPS work, or `wsl/PLAN-dashboard.md` for WSL work. Plan documents are written in Vietnamese.

## Special Directories

**`.git/`:**
- Purpose: Git metadata.
- Generated: Yes (by git).
- Committed: Not applicable.

**`.planning/codebase/`:**
- Purpose: Codebase analysis documents for GSD commands.
- Generated: Yes (by `/gsd-map-codebase`).
- Committed: Not determined by this analysis; the application does not write here.

**Runtime-only directories (not in the repository):**
- `~/.devportal/` (WSL: settings, `metrics.sqlite`, token), `/var/lib/devportal/` (WSL: jobs, nginx backup and trash), `/etc/devportal.conf` and `/etc/devportal/php-map.entries` (WSL: installed config).
- `~/.vpsportal/` (VPS dashboard data: keys, server list, token, cache), `/var/lib/vpsctl/` and `/srv/apps/` (VPS: state, backups, deployed apps). These must never be committed.

**`wsl/assets/vendor/` and `vps/dashboard/assets/vendor/`:**
- Purpose: Vendored uPlot, with license.
- Generated: No (copied in). Committed: Yes.

---

*Structure analysis: 2026-12-11*
