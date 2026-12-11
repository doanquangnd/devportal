---
last_mapped_commit: c72fa98d54d37546919c284a5e28f013f5dcb399
last_mapped_at: 2026-12-12
---
<!-- refreshed: 2026-12-11 -->
# Architecture

**Analysis Date:** 2026-12-11

## System Overview

The repository holds two independent PHP-based control panels that share a design and some code, but do not share a runtime:

- **WSL Dev Portal** (`wsl/`) manages a local WSL2 development environment (nginx, PHP-FPM, MySQL, Redis, sites, Node).
- **VPS Portal** (`vps/`) manages a remote Ubuntu VPS. The dashboard runs locally and reaches the VPS only over SSH, where a single privileged Python helper (`vpsctl`) executes an allowlisted command set.

```text
 WSL Dev Portal (wsl/)                          VPS Portal (vps/)
 ─────────────────────────────────────          ──────────────────────────────────────────────
 Browser (localhost, https://portal.localhost)   Browser (localhost, https://vps.localhost)
   │  index.php  (GET ?part=… / POST ?act=…)      │  dashboard/index.php (GET ?part=… / POST ?act=…)
   │  collector.php (CLI, systemd timer, 1/min)   │  lib/transport.php  ── ssh (ControlMaster) ──┐
   ▼                                              ▼                                              │
 lib/*.php  (probes, actions, store, alerts…)   lib/{bootstrap,build,ci}.php                    │
   │  sudo -n devctl (root helper, bash)         │  local git/tar build via systemd-run --user    │
   ▼                                              ▼                                              ▼
 System: nginx, php-fpm, MySQL, Redis, systemd  Local artifacts (~/.vpsportal, backups)   VPS: user "panel"
   + ~/.devportal/metrics.sqlite (SQLite)                                                    └ sudo -n /usr/local/bin/vpsctl
                                                                                               (Python 3.10, JSON out)
                                                                                               ├ /var/lib/vpsctl/ (state, jobs, apps)
                                                                                               └ /srv/apps/<app>/ (releases, shared)
```

## Pattern Overview

**Overall:** Thin server-rendered-shell PHP controllers over a procedural function library, with a vanilla-ES-module frontend that calls the controller as a JSON API. Privileged work is isolated behind a single command-dispatch script (`devctl` on WSL, `vpsctl` on VPS).

**Key Characteristics:**
- No framework, no Composer dependencies, no build step for PHP or JS. Vendor code (uPlot) is vendored under `assets/vendor/`.
- Procedural PHP with global constants (`const` declarations in `lib/bootstrap.php`) and free functions. Each `lib/*.php` file is a module of functions loaded by an entry script via `require`.
- Entry scripts guard against direct inclusion with `define('DEVPORTAL', 1)` / `define('VPSPORTAL', 1)`; library files begin with `if (!defined(...)) { http_response_code(404); exit; }`.
- Every HTTP response is JSON via `out()`; errors via `fail()`. Both are defined in each `bootstrap.php`.
- Privileged operations never run in PHP directly. PHP calls a fixed helper with argv arrays (no shell string building), and the helper validates every argument against regex/allowlists.
- Long-running work is detached into systemd units (`systemd-run`) and tracked by job id with log offsets (polled by the UI).
- Local access only: the entry checks `REMOTE_ADDR` is `127.0.0.1`/`::1` and `HTTP_HOST` matches the expected host (anti-DNS-rebinding). Mutating requests require a per-install CSRF token (`portalToken()`, stored in the data directory, file mode 600).

## Layers

**HTTP entry / controller layer:**
- Purpose: Authorize the request, route `?part=` (reads) and `?act=` (writes), and serialize JSON.
- Location: `wsl/index.php`, `vps/dashboard/index.php`
- Contains: `switch` over `$part` for GET, `handleAct()` / inline `switch` over `$act` for POST.
- Depends on: all `lib/*.php` modules of its portal.
- Used by: `assets/js/app.js` (and feature modules) through `fetch('?part=…')` and `fetch('?act=…')` in `assets/js/core.js`.

**Command / action layer (PHP):**
- Purpose: Translate UI intent into system calls and validated helper invocations.
- WSL: `wsl/lib/actions.php` (`handleAct()`: service control, site create/delete, PHP settings, DB ops, process control, hosts, settings), `wsl/lib/nginx.php`, `wsl/lib/dbtools.php`, `wsl/lib/laravel.php`, `wsl/lib/workspace.php`.
- VPS: `vps/dashboard/lib/transport.php` (SSH), `vps/dashboard/lib/build.php` (local build and backup pulls), `vps/dashboard/lib/ci.php` (GitHub Actions workflow generation and key handling). Inline action handlers in `vps/dashboard/index.php` (`server-save`, `app-save`, `app-power`, `svc`, `ci-enable`, `backup-sync`, and similar).

**Probe / read layer (PHP):**
- Purpose: Collect system state for `?part=` responses and for the collector.
- WSL: `wsl/lib/probes.php` (services, ports, MySQL, Redis, PHP runtimes, Node, logs, CPU/RAM/disk), `wsl/lib/procs.php`, `wsl/lib/diskusage.php`, `wsl/lib/sitemon.php` (per-site health, Laravel errors, nginx access counts), `wsl/lib/projects.php`, `wsl/lib/hosts.php`.
- VPS: all remote state comes from `vpsctl status|inventory|audit|apps|metrics|job-status|logs` via `vpsctl()` in `vps/dashboard/lib/transport.php`; the PHP layer caches the last good `status` result per server (`cachePut`/`cacheGet`) to show data while the VPS is unreachable.

**Persistence layer (PHP):**
- WSL: `wsl/lib/store.php` writes time-series metrics to SQLite (`storePath()`, `storeWrite()`, `storeHistory()`, `storeLatest()`, `storeCompact()` rollups every 5 minutes). Settings are stored as JSON at `~/.devportal/settings.json` (`settings()`/`settingsSave()` in `wsl/lib/bootstrap.php`). Alert state lives in `wsl/lib/alerts.php`.
- VPS: `dataDir()` in `vps/dashboard/lib/bootstrap.php` (default `~/.vpsportal`, override by `VPSPORTAL_DATA`) holds the SSH key, `known_hosts`, the server list, the token, and the status cache. Local backup copies go to `localBakDir()` (`vps/dashboard/lib/build.php`). Writes use `writeAtomic()` (temp file + rename).

**Privileged helper layer:**
- WSL: `wsl/devctl` (bash, ~390 lines). Invoked as `sudo -n /usr/local/bin/devctl`. Has an outer wrapper that re-executes itself in a clean transient systemd unit, and a case-statement command whitelist (`php-install`, `php-ini`, `nginx-conf`, `service`, `apt-update`, and others). Config is read from `/etc/devportal.conf`.
- VPS: `vps/agent/vpsctl` (Python 3.10, ~3,760 lines, standard library only). Invoked as `sudo -n /usr/local/bin/vpsctl` by the `panel` user. A `COMMANDS` dict (around line 3712) maps every allowed subcommand to a handler and a help string; `main()` returns exactly one JSON object on stdout. Subprocesses always use list argv.

**Background / scheduled layer:**
- WSL: `wsl/collector.php` runs once a minute from `wsl/systemd/devportal-collector.timer` (service unit `wsl/systemd/devportal-collector.service`, `Nice=10`, idle I/O). It measures each probe independently (one failing probe does not abort the run), writes samples, evaluates alerts, runs health checks and optional auto-backups. A lock file prevents overlapping runs.
- VPS: `vpsctl collect` is designed to run from cron on the VPS (see `vps/PLAN.md` §7). The dashboard does not run a collector. Telegram alerts are planned to be sent from the VPS side (`vpsctl alert-config`, `alert-test`, `collect`).

**Frontend layer:**
- Purpose: Render tabs and charts, poll `?part=` endpoints, and submit actions with the CSRF token.
- WSL: `wsl/assets/js/app.js` (entry, tab routing), with feature modules `dashboard.js`, `procs.js`, `projects.js`, `nginx.js`, `laravel.js`, `db.js`, `disk.js`, `alerts.js`, `settings.js`, shared helpers in `core.js`. Charts use uPlot from `assets/vendor/`.
- VPS: `vps/dashboard/assets/js/app.js` (entry), with modules `monitor.js` (server status), `manage.js` (services, logs, audit, inventory, job console), `apps.js` (app list, deploy, release, SSL), `backup.js`, and `core.js`. Note: `core.js` declares that it is copied from `wsl/assets/js/core.js` and must be kept in sync.
- Markup and CSS: the HTML shell lives in each `index.php`; styles are `wsl/assets/app.css` and `vps/dashboard/assets/app.css` / `vps.css`.

## Data Flow

### Primary Read Path (VPS server status)

1. Browser loads `vps/dashboard/index.php`, which checks `REMOTE_ADDR` and `HTTP_HOST` and renders the shell with a `<meta name=token>` value.
2. `core.js` calls `fetch('?part=status&id=<server>')` (`vps/dashboard/index.php`, `case 'status'`).
3. `needServer()` resolves the server from the data directory. `vpsctl($s, ['status'], 40)` in `vps/dashboard/lib/transport.php` builds an `ssh` command with ControlMaster options and runs `sudo -n /usr/local/bin/vpsctl status` as user `panel`.
4. `vpsctl` reads `/proc`, `systemctl`, `ss`, and `apt`-related files, and prints one JSON object.
5. On success `cachePut()` stores it; on failure the response includes `cached` so the UI can show the last known state.

### Primary Write Path (VPS: restart a service)

1. UI posts `?act=svc` with the token (`vps/dashboard/index.php`, `case 'svc'`).
2. The handler validates `svc` against `SVC_ACTIONS` (`vps/dashboard/lib/bootstrap.php`) and the unit name against `RE_ARG`.
3. `vpsctl svc <action> <unit>` (`cmd_svc`, `svc_check`) validates the unit against `WATCH_UNITS` and `RE_UNIT`, runs `nginx -t` before nginx actions, and refuses `stop`/`disable` on protected units.

### Long Job Path (VPS: app deploy, install)

1. The dashboard calls a job-starting command: `vpsctl job-start <kind>` for host tasks, or `vpsctl app-*` commands that queue an app job (`app-prepare`, `app-activate`, `app-init`, `app-ssl`). Job kinds are registered in `JOB_KINDS` (`vps/agent/vpsctl`, line ~839, extended by several `JOB_KINDS.update` blocks). The job runs through `_run` (`cmd__run`, line ~3552) inside a `systemd-run --unit=vpsctl-job-<id>` transient unit, so a dropped SSH session does not kill the work.
2. The job writes its log under `/var/lib/vpsctl/jobs/`. The UI polls `?part=job&id=<server>&job=<id>&off=<offset>`, which calls `vpsctl job-status <id> <offset>` and returns new bytes only.
3. Activation (`job_app_activate` at roughly line 2046) starts the new release on the free port, health-checks it, writes the nginx vhost, runs `nginx -t`, reloads, and rolls back to the previous vhost on 5xx or connection failure. The previous release is stopped after 30 seconds via `systemd-run --on-active`.

### Local Build Path (VPS: static frontend)

1. `vpsctl app-buildenv` returns public build variables (secrets are blocked).
2. `startLocalBuild()` in `vps/dashboard/lib/build.php` runs `vps/dashboard/bin/build-local.sh` with `systemd-run --user`, which clones the repository, checks out the exact SHA, builds, and produces a tarball.
3. `vpsctl app-upload <app> <release>` receives the tarball on stdin, rejects `..` and symlinks, requires `index.html`, and installs it as a static release.

### Push-to-Deploy Path (VPS)

1. `ciEnable()` in `vps/dashboard/lib/ci.php` generates an ed25519 key. The public key is installed on the VPS with `vpsctl ci-key <app> on`, locked with `command=`, and only the private key is handed to GitHub secrets.
2. The generated workflow (`ciWorkflow()`) calls `vpsctl ci <app> buildenv|deploy <sha>` over SSH.

### WSL Metrics and Alerts Path

1. `wsl/collector.php` (CLI, timer) calls the probes (`probes.php`, `sitemon.php`, `procs.php`, `dbtools.php`), then `storeWrite()` into SQLite and `alertsRun()`.
2. `wsl/index.php?part=live` reads `storeLatest()` plus live probes, and `?part=history` reads `storeHistory()` with range-based rollups.
3. Actions that need root (`service`, `php-install`, `nginx-conf`, `apt-update`) run `sudo -n devctl …` through `devctl()` in `wsl/lib/bootstrap.php`, or are launched as user units via `startUserJob()`/`startUserUnitJob()`.

**State Management:**
- Server-side state is files and SQLite (no session store, no database for the VPS side). The PHP process is stateless between requests.
- Client-side state is in-memory JS objects per tab; polling intervals refresh them.

## Key Abstractions

**Transport (VPS):**
- Purpose: Run `vpsctl` on a server over SSH with reuse and timeouts.
- Examples: `vps/dashboard/lib/transport.php` (`sshOpts()`, `sshDest()`, `remoteCommand()`, `runArgv()`, `sshMaster()`, `vpsctl()`).
- Pattern: Argv arrays with `escapeshellarg` on each remote token, monotonic timeouts (`mono()` via `hrtime`), and BatchMode SSH with a dedicated key and `known_hosts`. The planned `phpseclib` backend (for shared hosting) is not implemented; `vps/PLAN.md` §2 reserves that seam.

**Privileged helper command table:**
- Purpose: Single entry point with an explicit whitelist.
- Examples: `COMMANDS` in `vps/agent/vpsctl` (line ~3712); `case` block in `wsl/devctl` (line ~373).
- Pattern: Each command is a function that takes a list of strings, validates them (`_one_of`, `_none`, `RE_*` regexes, `RE_APP`, `RE_DOMAIN`, `RE_REPO`, `RE_CMD`), and returns a dict. `main()` wraps it in `{"ok": true|false}`.

**Application spec (VPS):**
- Purpose: Declarative description of a deployable app, stored as JSON.
- Examples: `/var/lib/vpsctl/apps/<app>.json` (written by `app-save`), validated by `app_validate()` in `vps/agent/vpsctl` (line ~1360), read by `app_spec()`.
- Pattern: Each app gets a Linux user, a systemd slice (`app-<name>.slice`), a template unit `app-<name>@<release>.service`, a port pair, and releases under `/srv/apps/<app>/releases/<timestamp>-<sha7>`.

**Release / activation (VPS):**
- Purpose: Zero-downtime switch between releases.
- Examples: `job_app_prepare()` (~line 1944), `job_app_activate()` (~line 2046), `render_vhost()` (~line 1524), `render_unit()` (~line 1571), `app_releases()` (~line 1480).
- Pattern: Blue/green on two ports. Health check first, then `nginx -t`, reload, verify through nginx, and roll back on error.

**Metrics store (WSL):**
- Purpose: Time-series persistence with rollups.
- Examples: `wsl/lib/store.php` (`storeWrite`, `storeHistory`, `storeLatest`, `storeSums`, `storeCompact`, `STORE_RANGES`).
- Pattern: Raw samples per minute, rolled up to 5-minute buckets, pruned by `keep_raw_hours` and `keep_rollup_days` from `SETTINGS_SCHEMA`.

**Settings schema (WSL and VPS):**
- Purpose: Declarative, validated user settings.
- Examples: `SETTINGS_SCHEMA` in `wsl/lib/bootstrap.php`; `cfgNormalize()` applies the bounds and regexes.
- Pattern: Key maps to `[default, min|regex, max|null, label]`.

**Alert rules (WSL):**
- Purpose: Declarative thresholds with open/resolve transitions.
- Examples: `alertRules()`, `alertsEvaluate()`, `alertsApply()`, `alertsRun()` in `wsl/lib/alerts.php`.

**Job (both sides):**
- Purpose: Long-running command with a log and status file.
- Examples: VPS `job_*` functions and `job_start`/`job_status` in `vps/agent/vpsctl`; WSL `startRootJob()`, `startUserJob()`, `jobStatus()` in `wsl/lib/bootstrap.php`; VPS local builds `ljobStatus()` in `vps/dashboard/lib/build.php`.
- Pattern: Job id `YYYYMMDD-HHMMSS-xxxx` (`RE_JOB_ID` in `vps/dashboard/lib/bootstrap.php`), log read by byte offset.

## Entry Points

**WSL web dashboard:**
- Location: `wsl/index.php`
- Triggers: HTTPS request to `https://portal.localhost` via nginx and php-fpm.
- Responsibilities: Access control, `?part=` reads (`live`, `static`, `history`, `alerts`, `settings`, `projects`, `nginx`, `procs`, `ports`, `du`, `laravel`, `db-extra`, `updates`, `job`, `log`), and `?act=` writes through `handleAct()`.

**WSL collector:**
- Location: `wsl/collector.php`, unit template `wsl/systemd/devportal-collector.service`, timer `wsl/systemd/devportal-collector.timer`
- Triggers: systemd timer every minute.
- Responsibilities: Sample metrics, evaluate alerts, sitemon health checks, auto-backups.

**WSL privileged helper:**
- Location: `wsl/devctl` (installed as `/usr/local/bin/devctl` by `wsl/install.sh`)
- Triggers: `sudo -n` from the web process.
- Responsibilities: Root-level service, nginx, PHP and apt operations.

**VPS dashboard:**
- Location: `vps/dashboard/index.php` (installed by `vps/install.sh`)
- Triggers: HTTPS request to `https://vps.localhost`.
- Responsibilities: Server list, status, inventory, services, logs, jobs, apps, backups, CI enablement, alert configuration.

**VPS helper (remote):**
- Location: `vps/agent/vpsctl` (installed at `/usr/local/bin/vpsctl` on the VPS by `vps/agent/bootstrap.sh`)
- Triggers: `ssh panel@<vps> sudo -n /usr/local/bin/vpsctl <cmd>`, the systemd job unit `_run`, and cron/timer `collect`.
- Responsibilities: Everything that touches the VPS system state.

**Installers:**
- `wsl/install.sh`: installs the WSL dashboard, `devctl`, sudoers rules, nginx site, and timers.
- `vps/install.sh`: installs the VPS dashboard locally.
- `vps/agent/install-remote.sh`: run from the workstation, creates the dashboard SSH key, uploads `vpsctl` and `bootstrap.sh`, runs bootstrap over the existing SSH access, then tests `panel` access.
- `vps/agent/bootstrap.sh`: runs as root on the VPS, creates user `panel` with `restrict` key, sudoers entry, and `vpsctl`. Does not change existing services.

## Architectural Constraints

- **Threading:** Single-threaded PHP-FPM request model. Parallelism is only through external processes (`proc_open`, `systemd-run`). `vpsctl` is single-process per call.
- **Global state:** PHP `const` and `$HOME`/`$PATH` globals in both `bootstrap.php` files; `global $HOME` is used in `dataDir()` (`vps/dashboard/lib/bootstrap.php`). The `VPSPORTAL_TEST` constant switches `out()` to throw `OutException` for tests. `vpsctl` reads `VPSCTL_STATE`, `VPSCTL_APPS_ROOT`, `VPSCTL_DRYRUN` from the environment (`sudo` env_reset clears them in production).
- **Circular imports:** None. PHP modules rely on load order from the entry script (for example `wsl/index.php` requires `bootstrap.php` first and `probes.php` before `actions.php`). Functions are called across modules, so a new module must be added to the `require` list of every entry point that uses it.
- **Duplicated code:** `vps/dashboard/assets/js/core.js` is a copy of `wsl/assets/js/core.js`, and `vps/PLAN.md` §9 plans to move shared pieces to a `shared/` directory later. Until then, both copies must stay in sync by hand.
- **Shell and PHP trust boundary:** Every value crossing into `devctl` or `vpsctl` must pass a regex or allowlist on the helper side. The PHP side also validates (`RE_ARG`, `RE_SRV_ID`, `RE_JOB_ID`) but is not the security boundary.
- **Local-only UI:** Both dashboards reject non-localhost clients and non-matching `Host` headers. They are not meant to be exposed on a network.
- **Target OS assumptions:** `vpsctl` requires Python 3.10 (Ubuntu 22.04 default). `devctl` and the WSL stack assume Ubuntu on WSL2 with systemd.

## Anti-Patterns

### Re-implementing the transport or validation in each handler

**What happens:** Some handlers in `vps/dashboard/index.php` call `vpsctl($s, [...])` directly after validating inputs inline with `preg_match`, while others use the helpers `needServer()`, `needApp()`, `needRel()`.
**Why it's wrong:** Validation drift between handlers is easy to introduce, and a handler that forgets the check passes raw input to `vpsctl`.
**Do this instead:** Use `needServer()`, `needApp()`, `needRel()` (`vps/dashboard/index.php`) and the `RE_*` constants from `vps/dashboard/lib/bootstrap.php`. For a new remote call, route through `vpsctl()` with an argv array and validate on the `vpsctl` side as well (`_one_of`, `_none`, `RE_APP`).

### Adding a new JS helper without updating the shared copy

**What happens:** `vps/dashboard/assets/js/core.js` duplicates `wsl/assets/js/core.js`.
**Why it's wrong:** Fixes applied to one side silently diverge.
**Do this instead:** Make the same change in both files, or move the helper to a shared location when the planned `shared/` split is implemented.

### Calling `sudo` or root tools from a new PHP action without a helper command

**What happens:** The WSL dashboard has a few direct `shell` calls (`sh()` in `wsl/lib/bootstrap.php`) for read-only probes.
**Why it's wrong:** Read-only commands are safe, but any write that bypasses `devctl` breaks the privilege model.
**Do this instead:** Add a case to `wsl/devctl` (with validation) and call it through `devctl()` or `devctlIn()`. On the VPS side, add a `vpsctl` command to `COMMANDS` and call it through `vpsctl()`.

### Long operations run inline in the request

**What happens:** Operations that take many seconds must not block a PHP request.
**Why it's wrong:** PHP-FPM and SSH timeouts (`SSH_CONNECT_TIMEOUT = 8`, command timeouts 20–60s) will cut them off, and the user sees an error while the work continues or half-finishes.
**Do this instead:** Start a job (`job-start`, `startRootJob()`, `startUserJob()`, `startLocalBuild()`), return its id, and poll `?part=job` with an offset.

## Error Handling

**Strategy:** Fail fast with a JSON error object and an HTTP status; never throw to the browser.

**Patterns:**
- `fail(string $msg)` returns `{"ok": false, "error": ...}` (HTTP 200 unless a code is given). Both portals use this.
- `vpsctl` raises `Fail` (`vps/agent/vpsctl`, line 34) inside commands; `main()` converts it to `{"ok": false, "error": ...}` and exit code 1.
- SSH failures are classified by `sshError()` (`vps/dashboard/lib/transport.php`) into messages such as connection refused, permission denied, or timeout, and `conn` is returned so the UI can show cached data.
- Collector probes are independent: each `try` block records a failure and continues (`wsl/collector.php`).
- Service and nginx changes are guarded: `nginx -t` before reload in `vpsctl` (`cmd_svc`, `job_app_activate`) and in the WSL nginx writer (`wsl/lib/nginx.php`, which delegates the validated write to `devctl nginx-conf`, which restores the backup on failure).

## Cross-Cutting Concerns

**Logging:** Operational logs go to systemd journal (`journalctl -u vpsctl-job-<id>`), job log files (`/var/lib/vpsctl/jobs/`, WSL `userJobsDir()`), and collector output. `vpsctl logs` reads journal or fixed log files (`LOG_FILES` at line ~761, including nginx, mysql, syslog, auth, fail2ban). There is no structured logger in PHP.

**Validation:** Regex constants at the top of each `bootstrap.php` and in `vpsctl` (`RE_APP`, `RE_DOMAIN`, `RE_REPO`, `RE_CMD`, `RE_JOB`). Settings are validated by `cfgNormalize()`.

**Authentication:** No user login. Access is limited to localhost and the CSRF token on writes (`portalToken()`). Remote access uses an SSH key that is `restrict`ed on the VPS (`vps/agent/bootstrap.sh`). The `panel` user has no password, and its only sudo right is `/usr/local/bin/vpsctl`.

**Secrets:** Dashboard SSH key lives in the data directory (`~/.vpsportal/id_ed25519`), never in the repo. CI secrets are sent to GitHub, and the local copy of the private key is deleted after upload (`vps/dashboard/lib/ci.php`). Build variables with secret-like names are blocked by `vpsctl app-buildenv`.

---

*Architecture analysis: 2026-12-11*
