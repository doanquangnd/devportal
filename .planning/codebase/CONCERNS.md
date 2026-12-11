---
last_mapped_commit: c72fa98d54d37546919c284a5e28f013f5dcb399
last_mapped_at: 2026-12-12
---
# Codebase Concerns

**Analysis Date:** 2026-12-11

## Tech Debt

**Monolithic VPS agent script:**
- Issue: `vpsctl` is a single ~3,760-line Python file holding CLI dispatch, app release/deploy, DB provisioning, backup/restore, monitoring, alerting (Telegram), CI key management and bootstrap helpers (59 `cmd_*`/job functions).
- Files: `vps/agent/vpsctl`, `vps/agent/bootstrap.sh`, `vps/agent/install-remote.sh`
- Impact: Hard to review, test and change safely; a change in one area (e.g. backup) can affect root-level code paths used by others. The file runs as root via sudo.
- Fix approach: Split into a package (e.g. `vpsctl/deploy.py`, `vpsctl/backup.py`, `vpsctl/monitor.py`, `vpsctl/ci.py`) while keeping the single installed entry point, and add unit tests per module.

**Monolithic dashboard and PHP modules:**
- Issue: Large files mix HTTP routing, HTML rendering and business logic. `wsl/lib/probes.php` (~550 lines), `wsl/lib/actions.php` (~530 lines, one `handleAct()` switch of many actions), `wsl/lib/procs.php` (~480), `vps/dashboard/index.php` (~475).
- Files: `wsl/lib/actions.php`, `wsl/lib/probes.php`, `wsl/lib/procs.php`, `vps/dashboard/index.php`, `wsl/index.php`
- Impact: Every new action is added to one switch; validation and authorization logic is hard to audit as a whole.
- Fix approach: Move each action group into its own handler file with a shared validation layer; keep `index.php` as router only.

**Duplicated code between `wsl/` and `vps/dashboard/`:**
- Issue: Both dashboards carry their own copies of the same assets and helpers: `assets/js/core.js` (identical `esc()` helper), `assets/vendor/uPlot.esm.js` (6,140 lines duplicated), `assets/app.css` / `vps.css`, and PHP bootstrap/token code (`wsl/lib/bootstrap.php`, `vps/dashboard/lib/bootstrap.php`).
- Files: `wsl/assets/js/core.js`, `vps/dashboard/assets/js/core.js`, `wsl/assets/vendor/uPlot.esm.js`, `vps/dashboard/assets/vendor/uPlot.esm.js`, `wsl/lib/bootstrap.php`, `vps/dashboard/lib/bootstrap.php`
- Impact: Security fixes (escaping, token handling) must be applied twice and can drift.
- Fix approach: Extract a shared `common/` asset and PHP helper directory, or pin a single vendored copy and reference it from both dashboards.

**Hardcoded local development credentials:**
- Issue: `wsl/lib/bootstrap.php` declares `MYSQL_USER = 'dev'` and `MYSQL_PASS = 'dev'` as constants in source.
- Files: `wsl/lib/bootstrap.php`
- Impact: Acceptable for a local-only portal, but the password is committed and will be copied if the file is reused elsewhere.
- Fix approach: Read credentials from `~/.devportal/settings.json` or the environment, with the current values as the documented default only.

**Unpinned third-party GitHub Actions and Node runtime:**
- Issue: The generated CI workflow uses `actions/checkout@v4` and `actions/setup-node@v4`, which run on Node 20. `vps/PLAN.md` records that GitHub is forcing Node 24 and that the upgrade to v5 is deferred.
- Files: `vps/dashboard/lib/ci.php` (workflow generator), `vps/PLAN.md` (line ~289)
- Impact: Deprecation warnings now; failure risk when the runtime is removed.
- Fix approach: Change the generator to `actions/checkout@v5` and `actions/setup-node@v5`, then regenerate workflows for each app.

**Known leftovers on the VPS (from `vps/PLAN.md`):**
- Issue: Several cleanup items remain open after phases 3 to 5:
  - Old mailchecker unit `mail-checker-api` and the old mailchecker directory still exist.
  - Test backup directory `/var/backups/vpsportal/baktest` (~70 KB) still exists.
  - The old-directory cleanup ("Dọn unit cũ", then deletion) requires explicit confirmation.
  - Telegram bot token and chat ID must still be filled in the Monitoring tab before alerts are enabled.
- Files: `vps/PLAN.md` (phase 3, 4, 5 "Còn lại" sections)
- Impact: Duplicate services and stale files on a 2 GB VPS; alerting is inactive until configured.
- Fix approach: Remove `mail-checker-api` and the old directory after confirmation; delete the `baktest` backup; enable Telegram alerts through the dashboard.

**Stale planning notes in the repo:**
- Issue: `wsl/yeucau.md` and `wsl/PLAN-dashboard.md` are planning documents with dated content and open items (for example "Dung lượng khác còn lại" disk cleanup items) that are not tracked as issues.
- Files: `wsl/yeucau.md`, `wsl/PLAN-dashboard.md`
- Impact: Readers may treat completed or abandoned plans as current.
- Fix approach: Mark each item as done, dropped or open, or move completed plans into an archive folder.

## Known Bugs

No confirmed open bugs were found during static review. The following are unverified risks rather than reproduced failures:

**Ports table rendering in process view (unverified escaping):**
- Symptoms: If process names, working directories or command lines contain HTML, they could break the table or inject markup.
- Files: `wsl/assets/js/procs.js` (ports table rendering around line 81-90)
- Trigger: A listening process whose command line or path contains `<` or `&`.
- Workaround: None needed if the row fields are escaped with `esc()`; confirm the field interpolations in the row template.

## Security Considerations

**Telegram bot token stored in plaintext on the VPS:**
- Risk: The Telegram token and chat ID are kept in the monitoring config read by `vpsctl`, which runs as root. A leaked token lets anyone post to the chat or control the bot.
- Files: `vps/agent/vpsctl` (`tg_send`, monitoring config defaults around line 2305 and 2484-2494)
- Current mitigation: The token is masked in exception messages (`msg.replace(token, "***")`); the request goes over HTTPS.
- Recommendations: Store the config file with mode `0600` owned by root (verify the write path), never echo the token in `vpsctl` status output, and rotate the token if it was ever pasted into logs or chat.

**Root-level command surface via sudo:**
- Risk: The `panel` user may run `/usr/local/bin/vpsctl` as root with `NOPASSWD`. Any bug in the 3,760-line script, including argument handling for `app-*` jobs, gives root-level effects.
- Files: `vps/agent/bootstrap.sh` (sudoers written to `/etc/sudoers.d/vpsctl`), `vps/agent/vpsctl`
- Current mitigation: `subprocess` is always called with argument lists (no shell string building, per the header of `vpsctl`); SSH keys for CI are restricted with `restrict,command="sudo -n /usr/local/bin/vpsctl ci <app> ..."`; `ci` accepts only `buildenv` and `deploy <40-char sha>`.
- Recommendations: Add an automated test that feeds malformed app names and SHAs to `ci` and `app-*` jobs; keep the `ci` command allowlist as the only entry from GitHub-side keys; review every `os.chmod`/`chown` target under `/srv/apps`.

**SSH host key trust on first use (dashboard side):**
- Risk: The dashboard connects with `StrictHostKeyChecking=accept-new` and its own `known_hosts`, so the first connection to a server trusts whatever key it presents.
- Files: `vps/dashboard/lib/transport.php` (line ~58-59), `vps/dashboard/lib/ci.php` (known_hosts for CI is pinned, `StrictHostKeyChecking yes`)
- Current mitigation: The dashboard key and `known_hosts` are stored under `~/.vpsportal`; CI workflows verify the host key against the stored line.
- Recommendations: Require the host key fingerprint to be checked by a human on first connect ("Kiểm tra kết nối" step), and warn when the key changes instead of silently replacing it through `ssh-keygen -R`.

**Local dashboards listen on localhost with CSRF token only:**
- Risk: `wsl/index.php` and `vps/dashboard/index.php` allow write actions based on a per-install token and a localhost restriction. Other local processes running as the same user can read the token from `~/.devportal` or `~/.vpsportal` and perform actions.
- Files: `wsl/lib/bootstrap.php` (token file near line 199), `vps/dashboard/lib/bootstrap.php` (token near line 63), `wsl/index.php`, `vps/dashboard/index.php`
- Current mitigation: Localhost-only access; `htmlspecialchars` on the token in the `<meta>` tag.
- Recommendations: Check the `Host` and `Origin` headers, not only the source address, and keep token files at mode `0600`.

**Destructive database actions in the WSL portal:**
- Risk: `db-drop` runs `DROP DATABASE` on a user-provided name. Name validation (`RE_DB`, system DB exclusion) and a typed confirmation are in place; this is the correct pattern but it is single-layer.
- Files: `wsl/lib/actions.php` (lines ~205-217), `wsl/lib/probes.php` (`CREATE DATABASE` at line ~183)
- Current mitigation: Regex validation, system DB blocklist, and `confirm` must equal the name.
- Recommendations: Keep the regex check inside the DB helper so every caller is covered; add a test for names such as `mysql` in uppercase.

**Secrets in tracked repository (review required):**
- Risk: Credentials or environment values must never be committed. The repo tracks `wsl/lib/bootstrap.php`, which holds a local dev DB password in source.
- Files: `wsl/lib/bootstrap.php`, `vps/PLAN.md`
- Current mitigation: `wsl/.gitignore` exists; the dashboard SSH key is kept under the user data directory (`~/.vpsportal`), outside the repo.
- Recommendations: Keep server addresses out of tracked fixtures and docs (for example the test server data in `vps/dashboard/tests/unit.php`); add a pre-commit secret scan.

## Performance Bottlenecks

**Per-minute collection on a 2 GB VPS:**
- Problem: `vpsctl-collect.timer` runs `vpsctl collect` every minute and also samples the database and process list.
- Files: `vps/agent/vpsctl` (collect job), `vps/PLAN.md` (phase 3, ~85 ms per run)
- Cause: Frequent `systemctl show` and process scans on a small host, plus the monitoring store growing with retention.
- Improvement path: Keep the single `systemctl show` call (already done); increase the interval for disk/network metrics; cap sample retention in the store.

**WSL disk and RAM use:**
- Problem: `wsl/yeucau.md` documents high memory and disk use in WSL2 (Docker Desktop VHDX, `swap.vhdx`, MySQL binlogs, npm and composer caches).
- Files: `wsl/yeucau.md`, `wsl/lib/diskusage.php`, `wsl/lib/store.php` (SQLite `VACUUM` at line ~270)
- Cause: Caches and logs grow without limits; `du` scans run on demand with `timeout 300`.
- Improvement path: Add scheduled cleanup for the listed caches, and cache `du` results between page loads.

**Telemetry store maintenance:**
- Problem: `wsl/lib/store.php` runs `VACUUM` and `wal_checkpoint(TRUNCATE)` during cleanup, which can block the collector.
- Files: `wsl/lib/store.php` (lines ~268-270)
- Cause: Full-database VACUUM on each cleanup cycle.
- Improvement path: Run `VACUUM` only when freed space exceeds a threshold, not on every cycle.

## Fragile Areas

**Blue/green deploy and nginx vhost switching:**
- Files: `vps/agent/vpsctl` (activation logic; vhost write to `sites-available/vpsportal-<app>.conf`), `vps/PLAN.md` (phase 2 activation section)
- Why fragile: Activation writes a vhost, runs `nginx -t`, reloads, and rolls back on 5xx or `000` responses. A failure between writing the vhost and the rollback leaves nginx pointing at a stopped release.
- Safe modification: Test every change with a fake nginx and the `vps/dashboard/tests/fake-ssh` harness before touching a live site; never reload nginx without `nginx -t` passing first.
- Test coverage: `vps/dashboard/tests/unit.php` covers the dashboard side only (4 assertion helpers in one file); no test runs `vpsctl` activation logic against a fake nginx.

**Restore flow:**
- Files: `vps/agent/vpsctl` (`app-restore`), `vps/PLAN.md` (phase 4)
- Why fragile: Restore stops the Python process, drops and reloads MySQL databases, and replaces shared files. A partial failure after `DROP DATABASE` is recoverable only through the `-pre` backup.
- Safe modification: Verify the `-pre` backup and SHA256 check first; test restore into a scratch app before changing this path.
- Test coverage: No automated restore test is listed in the repo.

**Global DB settings in the WSL portal:**
- Files: `wsl/lib/dbtools.php` (lines ~150-170)
- Why fragile: Slow-query logging toggles `SET GLOBAL` variables and `TRUNCATE TABLE mysql.slow_log`; a crash between enable and restore leaves global logging changed.
- Safe modification: Use `try/finally` around the toggle so logging is restored on error.
- Test coverage: `wsl/tests/unit-devtools.php` is a single-check file.

**Shell-out parsing of Windows paths:**
- Files: `wsl/lib/hosts.php` (line ~145), `wsl/lib/workspace.php` (line ~133), `wsl/lib/bootstrap.php` (`shell_exec` helpers, lines ~92, 252, 305)
- Why fragile: Calls `wslpath` and parses `powershell.exe` output; output format changes in Windows or WSL break the page silently.
- Safe modification: Check the exit code and fall back to "unknown" in the UI rather than an empty value.

## Scaling Limits

**Single-host architecture:**
- Current capacity: One WSL2 instance (dev) and one 2 GB VPS (lab), each managed by its own dashboard.
- Limit: Memory on a 2 GB VPS is shared between all apps, MySQL, and the agent; no swap-aware limits are set per app beyond systemd slices.
- Scaling path: Per-app memory limits via systemd slices (already partly in place in `vpsctl`), and a second VPS registered in the dashboard server list.

**SQLite metrics store:**
- Current capacity: Raw samples kept 48 hours, 5-minute rollups kept 30 days (defaults in `SETTINGS_SCHEMA`, `wsl/lib/bootstrap.php`).
- Limit: Single-writer SQLite; concurrent collector and page requests depend on `busy_timeout = 5000`.
- Scaling path: Keep retention tunable (already in settings); move to a separate database only if the collector and dashboard need concurrent writes.

## Dependencies at Risk

**GitHub Actions versions:**
- Risk: `actions/checkout@v4` and `actions/setup-node@v4` run on Node 20 (see Tech Debt above).
- Impact: Workflows for every push-to-deploy app.
- Migration plan: Update the generator in `vps/dashboard/lib/ci.php` to v5 and regenerate workflows.

**Vendored uPlot library:**
- Risk: `uPlot.esm.js` is copied into two projects with no version recorded in the file path.
- Impact: Upgrades must be applied twice; a security fix in one copy is not applied to the other.
- Migration plan: Record the version in `assets/vendor/` and keep one source.

## Missing Critical Features

**Automated restore and deploy verification:**
- Problem: No automated test covers backup restore or the blue/green activation on a real or fake host.
- Blocks: Confident changes to phases 2 and 4 (deploy, backup, restore).

**Backup offsite copy:**
- Problem: Backups are stored in `/var/backups/vpsportal/<app>/` on the same VPS, with a copy pulled to the local machine only when the dashboard is opened.
- Blocks: Recovery if the VPS disk or account is lost while the dashboard is not opened.

**Alert delivery verification:**
- Problem: Telegram alerts are inactive until the bot token and chat ID are entered (`vps/PLAN.md`, phase 3 "Còn lại").
- Blocks: Relying on the alerting system for live sites.

## Test Coverage Gaps

**VPS agent (`vpsctl`):**
- What's not tested: Activation, rollback, backup, restore, CI `ci <app> deploy` path, sudoers and `authorized_keys` writing.
- Files: `vps/agent/vpsctl`
- Risk: Root-level regressions reach the live VPS undetected.
- Priority: High

**WSL dashboard actions:**
- What's not tested: `wsl/lib/actions.php` handlers (service restart, DB create/drop, site creation), beyond the syntax check in `wsl/tests/smoke.sh`.
- Files: `wsl/lib/actions.php`, `wsl/tests/unit.php`, `wsl/tests/unit-devtools.php`
- Risk: Destructive DB and site actions break without notice.
- Priority: High

**Frontend JavaScript:**
- What's not tested: All modules in `wsl/assets/js/` and `vps/dashboard/assets/js/` are checked only for ES module syntax (`wsl/tests/smoke.sh`).
- Files: `wsl/assets/js/*.js`, `vps/dashboard/assets/js/*.js`
- Risk: Rendering and escaping regressions (see Known Bugs) are not caught.
- Priority: Medium

---

*Concerns audit: 2026-12-11*
