# Phase 1: Cleanup and agent foundation - Research

**Researched:** 2026-12-12
**Domain:** Root-level Python agent hardening (`vps/agent/vpsctl` 0.8.2, stdlib only) + framework-free PHP/vanilla-JS dashboard; Ubuntu 22.04, systemd 249, nginx, php-fpm
**Confidence:** HIGH for code facts and agent mechanics (read live source, ran local experiments); MEDIUM for numeric thresholds and live-VPS state (cannot read the VPS; see Assumptions Log)

> Research was read-only against the VPS (no ssh, no `install-remote.sh`). Local experiments ran only in the scratchpad dir. The `.planning/codebase/` map is stale: everything below comes from the live tree. `git status` shows `vps/` clean, so line numbers are for committed vpsctl 0.8.2 (`VERSION = "0.8.2"`, vpsctl:22).

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**Cleanup of leftovers**
- **D-01:** Removal goes to a **trash with 7-day retention**, not immediate delete. The agent moves the item into a trash area under the agent state dir (e.g. `/var/lib/vpsctl/trash/<timestamp>-<name>.tar.gz`), **compressed as tar.gz**, with a manifest (original path, owner/mode, size, time, reason). Items older than 7 days are purged automatically (reuse an existing timer/collector or a daily job). — **Reversibility:** reversible
- **D-02:** The trash list offers **Khôi phục** (restore to original path with original ownership; refuse if the path exists again) and **Xoá ngay**. If free disk is not enough to write the compressed copy, the move is refused with a message suggesting "Xoá ngay" (permanent delete after typed confirmation).
- **D-03:** The cleanup UI is a **general "Còn sót" section in Kiểm kê** (inventory), not a one-off button on the mailchecker page. Each item has a cleanup button, a confirm dialog (`ask()` with impact list: path, size, what references it), and goes through a vpsctl job.
- **D-04:** Leftovers are detected **by rules**, not hard-coded names:
  - systemd unit / nginx vhost whose working dir / root points to a directory no managed app uses (e.g. `mail-checker-api`);
  - the `adopt.from` source dir of an app that finished adoption;
  - backup directories under `/var/backups/vpsportal/<name>` for apps that no longer exist (e.g. `baktest`).
  Rules must never flag anything belonging to a managed app, system packages, or user `bibabibo`.
- **D-05:** **Hard block** when the item is still in use: refuse if the unit is active/enabled, a process has files open inside the dir (`/proc/*/cwd|fd` scan or `fuser`), or any enabled vhost/unit/managed app spec references the path. No override. mailchecker cannot be affected by construction.
- **D-06:** After this round, only **update PROJECT.md** (migration done). No new "Cần chú ý" rule for leftovers or trash expiry. Inventory simply stops listing leftovers.
- **D-07:** Each actual removal on the live VPS still needs the owner's confirmation in chat before running (project rule); the panel's confirm dialog is in addition, not a replacement.

### Claude's Discretion (owner: "decide from research")
- **Locks (CORE-05):** refuse immediately (no queue) with "Đang có thao tác khác chạy (…)". Extend the existing per-app check in `cmd_job_start` and generalise the `apt` flag into a "heavy" flag (apt installs, builds/composer/npm fallbacks, backups/restores, trash compress). Use `flock` files so jobs started outside `cmd_job_start` (CI `ci deploy`) honour the same lock.
- **Preflight (CORE-06):** before activation, require `MemAvailable ≥ 2 × MemoryMax(new) + margin (~150 MB)` for blue/green HTTP apps (1× for recreate strategy) and free disk ≥ max(release size × 2, 500 MB). Refuse with a clear Vietnamese message; no "continue anyway" in this phase. Tune numbers in research/planning.
- **Version skew (CORE-07):** `version` returns `{version, schema, drivers, types}`; dashboard shows agent version per server, hides unsupported types, and shows a warning (not a hard block) when the agent is older than the dashboard expects, with the `install-remote.sh` hint. No auto-update.
- **vpsctl packaging:** stays a **single file** in this phase (zipapp split is optional and not needed for the seam). Revisit only if the file becomes unmanageable.
- **Config guard (CORE-03):** one helper under a global `flock`: write temp → install → `nginx -t` (or `php-fpm<v> -t`) → on failure restore previous file and re-test → `reload` only (never restart) → verify with a real request where applicable.
- **Golden tests (CORE-01):** extend `vps/dashboard/tests/unit.php` (DRYRUN + env overrides) or add a Python test runner; snapshot rendered vhost/unit and DRYRUN activate/prepare logs for static + Python specs.
- **Server id in chain (CORE-08):** capture `ctx.cur()` once at chain start in `deployChain`/`vpsJob` (`apps.js`) and pass it through every step.

### Deferred Ideas (OUT OF SCOPE)
- "Cần chú ý" reminder for leftovers / trash about to expire — owner declined for now.
- Hard-block override for in-use items — declined (no override).
- Spec UI items (app on/off, deploy stepper, add-server wizard) — already placed in Phases 01.1 / 2 / 8.
</user_constraints>

<phase_requirements>
## Phase Requirements

| ID | Description | Research Support |
|----|-------------|------------------|
| CLEAN-01 | Remove leftover `mail-checker-api` unit from panel after confirm dialog listing what is removed, without affecting live mailchecker | Leftover rule `unit-adopted` (spec `adopt.unit` + `state.adopted`), hard-block checks, trash flow, before/after site probe (see Patterns 6, 7) |
| CLEAN-02 | Remove old mailchecker source dir and `baktest` backups, each after confirmation | Rules `adopt-dir` and `orphan-backup`; trash tar.gz with `nice`/`ionice`; ~900 MB old dir means disk preflight + heavy lock (Pitfalls 9, 10) |
| CLEAN-03 | Inventory no longer reports leftovers; PROJECT.md marks migration done | Detection returns empty after removal; clear `adopt.from`/`adopt.unit` in spec after trash; edit PROJECT.md Active→Validated (Runtime State Inventory) |
| CORE-01 | Existing apps deploy/activate/roll back exactly as before (goldens pass, live mailchecker unchanged) | Python unittest harness: in-process render goldens + DRYRUN log goldens with normalisation; capture baseline BEFORE any refactor (Pattern 1, Pitfalls 1, 2) |
| CORE-02 | One spec loader upgrades old specs in memory and refuses to save a newer spec | `load_spec`/`spec_upgrade`, `SPEC_SCHEMA`, tolerant vs strict read paths, 8 raw-read sites to replace (Pattern 2) |
| CORE-03 | Every nginx/php-fpm config write tested, restored on failure, applied with reload never restart | `config_lock()` + `ConfigTxn`; six write sites audited (Pattern 3, Pitfall 5) |
| CORE-04 | Repo-code commands run as app user with memory cap, never root | `run_capped()` via `systemd-run --wait --pipe -p User= -p MemoryMax=`; verified OOM behaviour; `git_info` root hazard found (Pattern 4, Pitfall 7) |
| CORE-05 | One heavy job and one deploy per app at a time; second shows "another operation is running" | `fcntl.flock` lock files acquired in `cmd__run`, pre-check in `cmd_job_start`/`cmd_ci` (Pattern 5, Pitfalls 3, 4) |
| CORE-06 | Activation refuses with clear message when memory/disk too low; old release keeps serving | `preflight()` at top of `job_app_activate`; corrected memory formula (CONTEXT formula would block live deploys) (Pattern 8, Pitfall 6) |
| CORE-07 | Dashboard shows agent version + supported types per server; hides unsupported types | `agent_caps()` merged into `status` + `version`; `status` already carries `version` and is cached per server (Pattern 9) |
| CORE-08 | Multi-step deploy keeps sending every step to the server it started on | Reproduced bug locally (all later steps sent to second server); capture `srv` once, node:test harness verified feasible (Pattern 10, Pitfall 8) |
</phase_requirements>

## Summary

The phase has two halves that meet at the end. The agent half hardens `vpsctl` (3769 lines, single file, stdlib only) with six shared mechanisms: a golden-test net, one spec loader, a guarded config transaction, a capped "run as app user" helper, flock-based locks, and a RAM/disk preflight. The cleanup half adds a rule-driven "Còn sót" flow with a 7-day tar.gz trash. The existing code already contains the seeds of almost everything (`undo` list in `job_app_activate`, `as_user`, `nginx_test`, per-app check in `cmd_job_start`, `backup_move`), so the work is generalising and wiring, not inventing. Everything can be done with stdlib plus tools already on the VPS (`systemd-run`, `tar`, `gzip`, `nice`, `ionice`, `flock` semantics via `fcntl`). **No new packages are installed anywhere.**

Four findings change the plan versus CONTEXT. (1) The CONTEXT preflight formula `2 × MemoryMax + 150 MB` double-counts: `MemAvailable` already excludes the running old instance, so blue/green needs only the *extra* instance. With a plausible `MemoryMax` of 600M the CONTEXT formula demands about 1.35 GB free on a 2 GB box and would refuse mailchecker deploys that succeed today, violating CORE-01. Use estimated extra instance RSS + margin. (2) D-05's "any managed spec references the path → block" collides with D-04 rule 2: the `adopt.from` of mailchecker *is* the dir to remove. The flow must exempt the owning app's own `adopt.*` reference and clear it after a successful trash. (3) Goldens must be captured from current code first; CORE-04 will *legitimately* change the `uv` lines of the prepare log (wrapper changes from `runuser` to `systemd-run`), so the plan needs "baseline commit, then reviewed deltas". (4) `app-scan` runs `git status` as root with `safe.directory=*` on a directory owned by another user; verified locally that this executes a repo-configured `core.fsmonitor` command, so it is a real CORE-04 hazard (one-line fix: `-c core.fsmonitor=false`, or run git as the owner).

**Primary recommendation:** Build in this order: Wave 0 test harness + baseline goldens (CORE-01) → spec loader (CORE-02) → locks + config transaction + capped runner (CORE-05/03/04) → preflight (CORE-06) → agent caps + dashboard version/type display + `srv` capture with a node test (CORE-07/08) → leftovers/trash agent + UI (CLEAN) → bump to 0.9.0, redeploy via the pre-approved `install-remote.sh`, then owner-confirmed removals one at a time, then edit PROJECT.md.

## Architectural Responsibility Map

| Capability | Primary Tier | Secondary Tier | Rationale |
|------------|-------------|----------------|-----------|
| Spec loading/upgrade/refusal (CORE-02) | Agent (root Python) | Dashboard (displays `schema`) | Agent owns validation; JS/PHP stay type-agnostic |
| Config guard, locks, preflight, capped runs (CORE-03/04/05/06) | Agent | — | Only the agent touches nginx, php-fpm, systemd, `/proc` |
| Leftover detection + trash/restore/purge (CLEAN) | Agent (read cmd + job kinds) | Dashboard (list, `ask()` dialog, typed confirm) | Dashboard never sends paths; sends opaque ids from an allowlist and the agent re-derives paths |
| Trash auto-purge | Agent (collector/backup timer) | — | Must run without the dashboard open |
| Agent version/types display and hiding (CORE-07) | Dashboard JS | Agent (`status`/`version` payload) | Capabilities reported by agent, interpreted in JS helper |
| Server id capture in deploy chain (CORE-08) | Browser JS | PHP (already per-request `id`) | Bug is purely client-side; PHP is stateless per request |
| Golden/regression tests | Python unittest (agent) + `node --test` (JS) + existing PHP runner | — | Render/activate logic lives in the agent; chain logic in JS |
| VPS removals + PROJECT.md edit (CLEAN-03) | Owner via panel, executor edits docs | — | Live changes need owner confirmation per removal |

## Standard Stack

### Core
| Library / tool | Version | Purpose | Why Standard |
|----------------|---------|---------|--------------|
| Python stdlib (`fcntl`, `shutil`, `tarfile`, `subprocess`, `unittest`, `importlib`) | Python 3.10.12 `[VERIFIED: python3 --version locally]` | Locks, disk usage, tests, module load | Project constraint: vpsctl stays stdlib-only `[CITED: .planning/PROJECT.md Constraints]` |
| `fcntl.flock` | stdlib | Per-app, heavy and config locks | Released by the kernel on process death; verified below |
| `systemd-run` | systemd 249.11 on jammy `[CITED: packages.ubuntu.com/jammy/systemd]`; local WSL has the same `249.11-0ubuntu3.23` `[VERIFIED: systemctl --version]` | Capped, app-user execution of repo code (`--wait --pipe -p User= -p MemoryMax=`) | Already used by `cmd_job_start` and `defer_stop`; cgroup v2 present `[VERIFIED: stat -fc %T /sys/fs/cgroup → cgroup2fs]` |
| GNU `tar` 1.34 + `gzip` 1.10 + `nice`/`ionice` | on system `[VERIFIED: local versions]` | Trash archive with owner/xattr fidelity, low priority | Python `tarfile` does not carry xattrs/ACLs; `make_backup` already uses `nice` pipelines |
| `nginx -t`, `php-fpm<v> -t` | nginx 1.18 local, php-fpm8.3 local `[VERIFIED]` | Config validation | Exit 1 on bad nginx config, exit 78 on bad php-fpm config `[VERIFIED: ran both locally on scratch configs]` |
| `node --test` (built-in runner) | Node 26.14 locally `[VERIFIED]` | CORE-08 chain test with fake DOM | No dependency; import of `apps.js` under a Proxy fake DOM works `[VERIFIED: probe]` |

### Supporting
| Tool | Purpose | When to Use |
|------|---------|-------------|
| `php vps/dashboard/tests/unit.php` (existing, 114 checks, 18 s) | Gate that must stay green | Every commit; append a call to the new Python/JS tests so there is one command `[VERIFIED: ran, "114 đạt, 0 lỗi"]` |
| `psmisc fuser` | Not required | `/proc` scan in Python is preferred (psmisc may be absent on the VPS) |

### Alternatives Considered
| Instead of | Could Use | Tradeoff |
|------------|-----------|----------|
| flock files | pid files / marker JSON in job meta | Stale after crash/reboot, racy; flock is kernel-cleaned (verified SIGKILL release) |
| `systemd-run -p MemoryMax` | `prlimit`/`ulimit -v` | RLIMIT_AS limits address space, not RSS; no cgroup OOM isolation; the transient unit protects MySQL/nginx |
| System `tar`+`gzip` pipeline | Python `tarfile` | `tarfile` drops xattrs/ACLs and reads slowly; restore "with original ownership" needs `--numeric-owner` |
| Python in-process goldens | Extending `unit.php` with `shell_exec` | In-process allows stubbing `has_cert`, `nginx_http2_on`, `run`; PHP route cannot stub |

**Installation:** none. `npm`/`pip` are not used. Package Legitimacy Gate: **no external packages are recommended**, so the audit table is empty.

## Package Legitimacy Audit

| Package | Registry | Age | Downloads | Source Repo | Verdict | Disposition |
|---------|----------|-----|-----------|-------------|---------|-------------|
| (none) | — | — | — | — | — | Phase uses stdlib and system tools only |

**Packages removed due to [SLOP] verdict:** none
**Packages flagged as suspicious [SUS]:** none

## Architecture Patterns

### System Architecture Diagram

```
                    Browser (https://vps.localhost)
  click "Dọn" / "Deploy"  ──►  JS handler captures srv = ctx.cur() ONCE
                                   │  ?act=job {id: srv, kind, params}   ?part=leftovers|trash {id: srv}
                                   ▼
                    index.php  (needServer(id) → vpsctl() → ssh panel@vps sudo -n vpsctl …)
                                   │ argv only, RE_ARG-checked
                                   ▼
 ┌──────────────────────── vpsctl (root) ─────────────────────────────────────────────────┐
 │ main() → COMMANDS (read cmds: version, status+caps, leftovers, trash-list)               │
 │          └─ job-start → cmd_job_start: validate params                                   │
 │                         ├─ pre-check locks (LOCK_NB probe) → Fail "Đang có thao tác…"    │
 │                         └─ systemd-run vpsctl-job-<id> … _run <id> <kind> <params>        │
 │ cmd__run (inside job unit):                                                               │
 │    acquire heavy (if flagged) → app-<n> (if app-* kind) with LOCK_NB, hold until exit     │
 │    JOB_FUNCS[kind]:                                                                       │
 │      app-prepare ─ preflight(disk) ─ git fetch/archive ─ run_capped(user, uv …)           │
 │      app-activate ─ preflight(RAM,disk) ─ start new unit/health ─ ConfigTxn(vhost):       │
 │             [config.lock] write → nginx -t → (fail: restore+retest) → reload → probe      │
 │             (probe worse: txn.rollback → retest → reload)                                 │
 │      leftover-trash ─ re-detect + hard-block checks ─ before-probe ─ tar|gzip → trash/    │
 │             ─ verify ─ remove source ─ clear spec adopt.* ─ after-probe (regress: restore)│
 │      trash-restore / trash-purge                                                          │
 │ collect (per-minute timer) / backup-all (03:30) → trash_purge_expired()                   │
 └───────────────────────────────────────────────────────────────────────────────────────────┘
        state: /var/lib/vpsctl/{apps/*.json, locks/*.lock, trash/<ts>-<name>.tar.gz + .json}
```

### Recommended Project Structure
```
vps/agent/
├── vpsctl                    # single file (decision); add sections, do not split
└── tests/
    ├── test_agent.py         # unittest: loader, locks, config txn, preflight, leftovers, trash
    ├── test_golden.py        # render goldens + DRYRUN log goldens (UPDATE_GOLDEN=1 to regenerate)
    └── golden/               # *.txt fixtures (vhost http, vhost ssl+http2 on/off, unit, activate, rollback, prepare, static-only)
vps/dashboard/
├── assets/js/{core,apps,apppage,manage,app}.js   # srv capture, agentInfo(), "Còn sót" section
├── index.php                                     # ?part=leftovers, ?part=trash (2 case lines)
├── lib/transport.php                             # add new VPSCTL_* test envs to procEnv() allowlist
└── tests/{unit.php (append calls), chain.test.mjs}
```

### Pattern 1: Golden tests (CORE-01) — capture first, refactor second
**What:** Two layers. (a) Pure render goldens: import vpsctl as a module via `SourceFileLoader` with `VPSCTL_STATE`/`VPSCTL_APPS_ROOT` pointing at temp dirs, stub `has_cert` and `nginx_http2_on`, call `render_vhost`/`render_unit`. (b) DRYRUN log goldens: call `job_app_activate` / `job_app_prepare` in-process with `m.DRY = True`, `redirect_stdout`, then normalise.
**Why in-process:** `render_vhost` depends on `has_cert()` (reads `/etc/letsencrypt/live/<domain>/fullchain.pem`), `nginx_http2_on()` (runs `nginx -v`, so output differs by machine), `os.path.exists(NGX_LOGFMT)`, and `os.path.isfile(.../403.html)`. A subprocess DRY run cannot stub those; in-process can. `DRY` is a module global read at call time, so `m.DRY = True/False` works `[VERIFIED: vpsctl:814 and call sites]`.
**Normalise before diffing:** temp root → `<ROOT>`; `\d{8}-\d{6}` timestamps (release ids come from `time.strftime`, so `::release 20261212-113829-0123456` changes every run `[VERIFIED: ran DRY prepare]`); `(\d+s)` durations in `✔ Xong (0s)`; `vpsctl-stop-…-<4hex>` from `defer_stop`'s `os.urandom(2)`; hostname in deploy-key comment.
**Cases (minimum):** static+python activate (first deploy), activate with existing active release (blue/green flip 8100↔8101), rollback (activate `previous`), static-only app, SSL vhost with `http2 on` both on and off, adopt flow (`adopt.unit/vhost/from`), prepare for static+python, prepare for static-only with `copy-static`, CI deploy.
**Policy:** baseline fixtures committed from *unmodified* code in the first plan. Later plans may only add lines to DRY goldens (lock, preflight, guarded steps); render goldens (vhost/unit) must never change in this phase. CORE-04 changes only the wrapper words of the `uv` lines; review that diff by hand.
**Run it from the one gate:** `php vps/dashboard/tests/unit.php` appends `exec('PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s vps/agent/tests')` and `node --test vps/dashboard/tests/` as `check()` items.

### Pattern 2: One spec loader with in-memory upgrade (CORE-02)
**What:** `SPEC_SCHEMA`, pure `spec_upgrade(d)`, `load_spec(name, strict=True)`, and replace every raw read.
**Raw reads to replace** `[VERIFIED: grep of APPS_DIR/app_spec/all_specs]`: `app_spec()` (1459-1465), `all_specs()` (2334-2342), `cmd_apps` (1649-1652), `cmd_app_save` (1675-1683: reads `old` and scans other apps' domains), `app_validate` port scan (1449-1451). Everything else already goes through `app_spec()`/`all_specs()`.
**Decision for the planner (recommendation):** `SPEC_SCHEMA = 2`; v1→v2 adds `schema: 2` and derived `runtime` (`"python"` if `python` else `"static"`). Do not add `workers/schedule/hooks` yet (nothing consumes them; Phase 3/4 add them additively). `app_validate` must emit `schema` and `runtime`, accept them on input (the dashboard JSON editor round-trips whatever `app-get` returned), and refuse input `schema > SPEC_SCHEMA` **and** an on-disk `old` with `schema > SPEC_SCHEMA`.
**Strict vs tolerant:** mutating/executing paths (`app-save`, init/prepare/activate/restore/delete/ci) call strict (refuse newer). Read-only listing paths (`apps`, `app-get`, `collect`, `backups`) load tolerant so monitoring never silently drops an app.
**No write on read:** loading must not rewrite the file. First save of a v1 file writes `<app>.json.v1.bak` once (glob `*.json` does not match `*.json.v1.bak`, so `all_specs()` is unaffected `[VERIFIED: glob patterns at 1449/1649/2336]`).
**Old agent compatibility:** an old agent (0.8.2) ignores unknown keys and its `app_validate` whitelist strips `schema`/`runtime` on save; that downgrade is the reason the dashboard must warn for old agents (Pattern 9).

### Pattern 3: Guarded config transaction (CORE-03)
**What:** `config_lock()` (global flock, blocking poll with deadline) + `ConfigTxn` recording undo steps (`write`, `link`, `remove`/move-away); `txn.apply(kind)` runs the test, reloads (never restarts), and on any failure restores the previous state, **re-tests the restored tree**, and raises with the test output. The lock is held through test, reload, and the caller's post-reload probe/rollback so a failing change is attributable to the process that wrote it (`nginx -t` validates the whole tree).
**Sites to route through it** `[VERIFIED: read each]`:

| Site | Today's behaviour | Gap |
|------|-------------------|-----|
| `job_app_activate` (2100-2158) | own `undo` list + `rollback_nginx` | rollback runs `nginx -t`/`reload` via `run()` and ignores their result; `systemctl reload` via `sh(check=True)` leaves the new vhost in place if reload fails |
| `job_app_ssl` (2206-2218) | restores old text on `nginx -t` failure | no re-test; if `old is None` the new file stays; reload failure not handled |
| `job_monitor_install` (2785-2806) | unlinks logformat on failure; per-vhost restore | restore not re-tested; second loop leaves earlier vhosts changed if a later one fails |
| `job_app_delete` (2262-2269) | moves vhost out, `nginx -t` failure raises | vhost already gone and not restored |
| `job_php_tune` (1045-1055) | writes pool + ini, `php-fpm -t` raises | **file stays installed when `-t` fails** (landmine for the next reload/boot) |
| `cmd_svc` nginx (758-759) | `nginx_test()` then action | take `config_lock` so it cannot test while a job holds a half-applied file |

**Out of scope:** `job_flashpanel_remove` already restores and is a one-off; mysql/sshd/redis/pg configs are not nginx/php-fpm (CORE-03 text). User-initiated `svc restart` stays as is; CORE-03 governs code paths that apply generated config.
**php-fpm:** `php-fpm<v> -t` exits 78 on a bad pool `[VERIFIED: pm = nonsense]` and 0 on good; apply with `systemctl reload php<v>-fpm`. The test covers the whole config incl. all `pool.d/*`.

### Pattern 4: Capped execution of repo code (CORE-04)
**What:** `run_capped(user, argv, cwd, env, mem="600M", …)` = `sh(["systemd-run", "--wait", "--pipe", "--collect", "-p", "User=…", "-p", "WorkingDirectory=…", "-p", "MemoryMax=…", "-p", "MemorySwapMax=0", "-p", "CPUWeight=20", "-p", "Nice=10", "-p", "OOMScoreAdjust=500"] + env_wrapper + argv)`, and `as_user()` becomes a thin caller.
**Verified on systemd 249.11 (local user manager, same package version as the VPS):** `--wait --pipe` with `-p MemoryMax=64M -p MemorySwapMax=0` on a 400 MB allocation prints `Finished with result: oom-kill` / `Main processes terminated with: code=killed/status=KILL` and exits 1; success exits 0 with `Finished with result: success`; `--pipe` works when stdout/stderr are a regular file (as in a `vpsctl-job-*` unit with `StandardOutput=append:`); `-p WorkingDirectory=` and an `env -i … ` wrapper after `--` work. **Do not pass `--quiet`**: the result lines are the only OOM evidence in the job log. `-p User=` needs the system manager (root job unit is) and was not exercised locally `[ASSUMED]`.
**Current callers** (all `uv`, vpsctl 2003-2025): `uv venv`, `uv pip install -c …`, `uv pip install`, `uv sync`. DRY mode prints one `$ systemd-run …` line per call, which is the intended golden delta.
**Adjacent root hazard found:** `git_info` (3592-3611, used by `app-scan`) runs `git -c safe.directory=* … status` as root on a dir owned by another user. `safe.directory=*` disables git's ownership protection and `git status` executes a repo-configured `core.fsmonitor` `[VERIFIED: git 2.34.1 (jammy) executed a marker script; `-c core.fsmonitor=false` blocked it]`; background: CVE-2022-24765 `[CITED: github.blog/2022-04-12-git-security-vulnerability-announced]`. Fix: add `-c core.fsmonitor=false` (and `-c core.hooksPath=/dev/null`) to both `g` lists, or run git as the directory owner.
**Static guard test:** an `ast` scan asserting no `sh()/run()` call in `vpsctl` has a first argv literal in `{"uv","npm","pnpm","composer","php","node","python","python3","wp","artisan"}` outside `run_capped` (cheap, prevents regressions in Phases 4-7).
**Planning resolution (plan revision, 2026-12-12):** the checker found more root git calls than `git_info`: `git_fetch`, `job_app_prepare` and the adopt/CI paths run git as root against `APPS_ROOT/<app>/repo.git`, and the adopt fallback runs root git inside the old user's repo with an ownership bypass. Plan 01-06 Task 3 resolves all of them: one hardened prefix `GIT = git -c core.hooksPath=/dev/null -c core.fsmonitor=false`; `repo_git(repo)` refuses (Fail) unless the app root, `repo.git`, its `config` and `hooks` are root-owned, not symlinks and not group/world-writable, and every `repo.git` call goes through it; the adopt fallback no longer runs root git in the foreign repo — the old owner builds a bundle through `run_capped` and root fetches from that bundle (verified on git 2.34.1); `git_info` runs as the directory owner with the hardened prefix and `--no-optional-locks`; the ownership-bypass config is removed; the AST guard also covers git argv. Root-run `<venv>/bin/python --version` calls are replaced by reading `pyvenv.cfg`.

### Pattern 5: Locks (CORE-05)
**What:** three lock families in `STATE_DIR/locks/` (0700): `heavy.lock`, `app-<name>.lock`, `config.lock`. Fixed order **heavy → app → config**; config is innermost and never held while acquiring another, so no cycles.
**Where acquired:** in `cmd__run` (the job process), based on the kind: heavy if flagged, `app-<params[0]>` if `kind.startswith("app-")` (existing rule at vpsctl:894-898). Hold until process exit; the kernel releases it on SIGKILL/OOM/unit stop `[VERIFIED: holder SIGKILLed with a live grandchild; lock acquired immediately after, because Python fds are non-inheritable]`.
**Pre-check:** `cmd_job_start` probes with `LOCK_NB` and releases, to raise `Fail("Đang có thao tác khác chạy (…)")` before creating a job (no failed job, no Telegram "job lỗi" noise). `cmd__run` re-acquires authoritatively; a lost race fails that job with the same message.
**Generalise the flag:** `JOB_KINDS` values are `(check, title, apt)` and `cmd_job_start` unpacks `check, title, apt = JOB_KINDS[kind]` (vpsctl:892); keep the 3-tuple, rename the meaning to `heavy`, and set it for: current apt kinds (`php-install`, `php-ext`, `redis-install`, `pg-install`, `fail2ban-install`, `apt-update`), plus `node-install`, `uv-install`, `app-prepare`, `app-ci-deploy`, `app-backup`, `backup-all`, `app-restore`, and the new trash/leftover kinds. `app-activate`, `app-init`, `app-ssl`, `app-delete` are per-app only.
**CI path:** `cmd_ci` calls `cmd_job_start(["app-ci-deploy", …])` (vpsctl:3485), so CI already shares the pre-check. But it writes the uploaded artifact to `CI_DIR/<app>.upload.tar.gz` (3476-3483) **before** the job start; a second concurrent push overwrites the first deploy's artifact. Move the lock pre-check ahead of the upload write.
**Not re-entrant:** a second `open()`+`flock` on the same file in the same process blocks forever. Never acquire app/heavy locks inside job functions (they call each other: `job_app_ci_deploy` → `job_app_prepare` → `job_app_activate`).
**Known limit (document, do not solve):** the dashboard chain is prepare → local build → upload → activate as separate jobs; locks cover each job, not the whole chain, so a CI deploy can land between steps and the dashboard's later activate then flips an older release. Phase 2's single `app-deploy` job is the real fix (ARCHITECTURE.md).

### Pattern 6: Leftover rules (D-04) — evidence-based, not name-based
Recommended precise rules (the CONTEXT wording is ambiguous because the old unit's working dir *is* inside mailchecker's `adopt.from`):

| Rule id | Candidate | Derived from | Opaque job id |
|---------|-----------|--------------|---------------|
| `unit-adopted` | `/etc/systemd/system/<adopt.unit>` real file | app spec `adopt.unit` AND `state.adopted` truthy | `unit <unit-name>` |
| `adopt-dir` | `<adopt.from>` directory | app spec `adopt.from` AND `state.adopted` truthy (path regex at vpsctl:1437: `^/(home|srv|var/www|opt)/[A-Za-z0-9._/-]{1,200}$`) | `dir adopt-<app>` |
| `orphan-backup` | `BAK_ROOT/<name>` dir | subdir matching `RE_APP` with no spec in `APPS_DIR` (`BAK_ROOT = os.environ.get("VPSCTL_BACKUP_ROOT", "/var/backups/vpsportal")`, vpsctl:2840) | `backup <name>` |
| `vhost-adopted` | adopted vhost file | `adopt.vhost` if still present (activate already moves it to backup, so usually empty) | `vhost <name>` |

Skip a generic "unit whose directory nobody uses" rule: it would flag the owner's own units.
**Planning resolution (owner, 2026-12-12): the "skip" advice above is NOT adopted.** D-04 rule 1 is a locked owner decision and stays general: any systemd unit or nginx vhost whose working directory / root points to a directory no managed app uses is a leftover (Plan 01-07 rules `unit-orphan` and `vhost-orphan`, effective `WorkingDirectory=`/`RootDirectory=` incl. drop-ins, vhost `root`/`alias` in sites-available, sites-enabled and conf.d). The four rules in the table above are attribution rules on top of it (they name the owning app and the spec field to clear), not a replacement. The owning-app exemption (Pitfall 10: a finished adoption's own `adopt.*` fields do not count as a use) and D-04's "never flag a managed app, system packages or bibabibo" guard (dpkg ownership, agent/managed files, symlinks, protected users, `APPS_ROOT`) keep the general rule from flagging the owner's own units; anything the guard cannot decide is not listed. The dashboard sends `(type, id)`; the agent re-runs detection and resolves the path itself (the PHP `RE_ARG` is `'/^[A-Za-z0-9@._-]{1,64}$/'`, bootstrap.php:13, so paths cannot be sent anyway).
**Never-flag guard (belt and braces):** final refusal if the resolved path is not `realpath`-clean, is a symlink or mount point, is inside `APPS_ROOT`, outside the allowed prefixes, or is owned by or inside the home of a protected user (`bibabibo`, constant `PROTECTED_USERS`).
**Soft warning (not a block):** `orphan-backup` of an app deleted on purpose is the last restorable copy (`app-delete` keeps backups by design, vpsctl:3305). Impact list shows file count and newest backup age.

### Pattern 7: Trash flow (D-01, D-02, D-05) and hard-block checks
1. Re-detect, resolve path, run **block checks** (collect all reasons): unit `ActiveState` ∈ {active, activating} or `UnitFileState` starts with `enabled`; any `/proc/<pid>/{cwd,exe,root}` or `fd/*` or `maps` path under the target (pure Python, reuse the `proc_list()` style at 599-616; handle ` (deleted)`); literal path found in `nginx -T`, other unit/timer files and drop-ins, `/etc/cron*` + crontabs, `/etc/supervisor/conf.d`, and every `APPS_DIR/*.json` **except the owning app's own `adopt.*` fields**; any symlink under `APPS_ROOT/*/(shared|current release)` whose target starts with the path (`os.walk` without following links).
2. Disk check: `shutil.disk_usage(trash dir)` free ≥ `du` of source + 200 MB (worst case incompressible); otherwise refuse with "Xoá ngay" hint (D-02).
3. Record `before = {domain: site_code(domain)}` for every managed app (pattern from `job_flashpanel_remove`, vpsctl:1211).
4. Archive: `tar --numeric-owner --xattrs --acls -C <parent> -cf - <name> | nice -n 19 ionice -c3 gzip -1 > <id>.tar.gz.part` (Popen pipeline like `make_backup`, vpsctl:2991-2993; level 1 because the old dir is ~900 MB on 1 vCPU `[CITED: vps/PLAN.md line 245]`), verify with `gzip -t` and a member-count compare, write the manifest JSON (original path, owner, mode, size, time, reason, expires_at; files 0600 in a 0700 dir; the tarball can contain `.env` secrets), `os.replace`, then remove the source with `nice ionice rm -rf --one-file-system -- <path>`.
5. For `unit` items: `daemon-reload`, `reset-failed`. For `adopt-dir`/`unit-adopted`: rewrite the owning spec through `load_spec` → mutate (`adopt.from`/`adopt.unit` = `None`) → `app_validate` → atomic save, under that app's lock. `git_fetch` and `job_app_activate` already tolerate a missing `adopt.from` (`isdir` guards at 1924/2070).
6. `after = site_code(...)`; any managed site changed → auto-restore from the just-made archive and fail loudly.
7. Restore: refuse if the path exists; re-validate `original_path` against the same allowlist (the manifest is root-owned but never trusted blindly); `tar -xpf --numeric-owner -C <parent>`; unit → `daemon-reload` (not enabled). Purge ("Xoá ngay") = unlink tar+manifest; the dashboard uses `ask({typed})` (confirmed in core.js: `typed` param).
   **Planning resolution (plan revision, 2026-12-12):** per D-02, a leftover's "Xoá ngay" is offered and accepted only when the trash has no room for it; for both permanent paths the typed name travels as a job param and the agent re-checks it against the item it derived itself (Plan 01-12). Vhost items are nginx config: removing or restoring one goes through the Pattern 3 transaction (`nginx -t`, restore + re-test on failure, reload only) under `config_lock` (Plan 01-12).
8. **Auto-purge:** `trash_purge_expired()` called from `cmd_collect` (gate to once per hour using the existing `MON_STATE`) and at the end of `job_backup_all`, both wrapped in `try/except`; deletes only `trash/*.tar.gz` + `.json` with a validated id pattern.

### Pattern 8: Preflight (CORE-06)
Run first in `job_app_activate` (before `site_probe`, before any unit start) so a refusal changes nothing; disk-only check at the start of `job_app_prepare`.
- **Memory (recommended replacement for CONTEXT's formula; approved by the owner on 2026-12-12 as a CONTEXT amendment under Preflight (CORE-06), implemented in Plan 01-13, constants calibrated at the owner-attended deploy in Plan 01-09):** blue/green overlap (python app, `rel != old_rel`, old active): `MemAvailable ≥ est_new + margin`, where `est_new = min(MemoryMax if set, max(1.25 × MemoryCurrent(app slice), 150 MB))`, falling back to `MemoryMax` or 300 MB if no reading; margin 150 MB. Same-release restart or recreate: `MemAvailable + old_current ≥ est_new + margin`. Static-only apps: skip memory.
- **Why not `2 × MemoryMax`:** `MemAvailable` (read by `meminfo()`, vpsctl:102-112) is measured with the old instance already resident.
- **Disk:** `shutil.disk_usage(APPS_ROOT).free ≥ max(500 MB, 2 × du(release))` (CONTEXT).
- **DRY mode:** print a fixed line (no live numbers) so goldens stay deterministic. Tests drive a pure `preflight_check(avail, free, need_mem, need_disk)`; for the end-to-end refusal use env overrides in the existing `VPSCTL_*` style (sudo `env_reset` strips them in production, per the comment at vpsctl:23).
- Message (Vietnamese, names both numbers): "RAM trống ~X MB, cần ~Y MB để chạy bản mới song song. Không kích hoạt; bản cũ vẫn phục vụ."

### Pattern 9: Version/caps (CORE-07)
`cmd_version` today is `def cmd_version(args):\n    return {"version": VERSION}` (vpsctl:3711-3712). Add `agent_caps()` returning `{"version", "schema", "drivers", "types"}` and merge `schema`/`types`/`drivers` into `cmd_status` too (276-294). The dashboard's per-server status poll already stores and caches `version` (`cachePut` in index.php `case 'status'`) and shows it in the server menu (`app.js:156`), so no new route or SSH call is needed. For now `types = ["static", "python"]` (the app `type` string at 1631 is a `+` join of those); drivers mirror it. JS helper `agentInfo(st)`: missing `types` ⇒ agent is old ⇒ `["static","python"]` and show the non-blocking warning with the `install-remote.sh` command (the `?part=servers` payload already returns `installer`, index.php:64). Bump `VERSION` to `0.9.0` and keep `AGENT_MIN` in JS. Nothing to hide exists today (no type picker; `TEMPLATE` in `apps.js` is python+static), so ship `visibleTypes(st)` used by the "Thêm app" dialog and covered by a node test; Phase 3's wizard consumes it.

### Pattern 10: Server id capture (CORE-08)
**Reproduced** with a fake-DOM harness (scratchpad probe): after step 1 starts and the active server flips to `srv-b`, every later request, including polling of step 1 and the activate job, goes to `srv-b`.
Root cause `[VERIFIED: read apps.js]`: `sid = () => encodeURIComponent(ctx.cur())` (line 9) is read inside `waitJob` (236), `vpsJob` (`post('job', { id: ctx.cur() …})`, 249), and `deployChain`'s `app-build`/`app-upload` posts (273, 279); `finally` calls `loadApps()` and `changed(name)` against whatever server is current.
**Fix:** `const srv = o.srv ?? ctx.cur()` at the top of `deployChain`; `vpsJob(srv, kind, params)`, `waitJob(kind, id, srv)`, every `post`/`get` uses `srv`; the `finally` only refreshes when `srv === ctx.cur()`. Also capture at the gesture in `deployDialog` (the app fetch happens after the dialog closes), in `apppage.js` handlers (`deployChain`, `deleteDialog`, `saveSpec`), and in `startJob` (`await ask(...)` happens before `ctx.cur()`). `followJob` already captures `it.srv` at `trayAdd`.
**Test:** `vps/dashboard/tests/chain.test.mjs` using `node:test` + the Proxy fake DOM (verified importable): mock `fetch`, flip `cur` after the first POST, assert every recorded request carries the original id and that the post-chain refresh is skipped.

### Anti-Patterns to Avoid
- **Acquiring locks inside job functions** (self-deadlock; Pattern 5).
- **Hold-less locks:** probing with `LOCK_NB` and releasing is only a pre-check; the authoritative lock lives in `cmd__run`.
- **Committing goldens after the refactor** (they would bake in the changes).
- **Sending paths from the dashboard** to the agent for cleanup (breaks the allowlist model).
- **`restart` of nginx/php-fpm in any new code path.**
- **Printing live numbers (RAM, sizes) into DRY logs** (non-deterministic goldens).
- **Clearing `adopt.*` in the spec before the archive is verified** (do it last, under the app lock).

## Don't Hand-Roll

| Problem | Don't Build | Use Instead | Why |
|---------|-------------|-------------|-----|
| Mutual exclusion | pid/marker files, job-meta scanning (`running_jobs()` is racy: meta is written before `systemd-run`, so the job is not yet "running") | `fcntl.flock` on lock files | Kernel releases on crash; verified |
| Memory cap for subprocess | `resource.setrlimit`, `ulimit -v`, polling RSS | `systemd-run -p MemoryMax -p MemorySwapMax=0` | Cgroup limit kills only the child, protects MySQL/nginx |
| Run as another user with env | `su`, `sudo -u`, manual `setuid` | `systemd-run -p User=` (transient unit) | One mechanism for cap + user + result reporting |
| Archive with owners/xattrs | Python `tarfile` for trash | GNU `tar --numeric-owner --xattrs --acls` | Restore "with original ownership" |
| Config validity | custom nginx/php-fpm parsers | `nginx -t`, `php-fpm<v> -t` | Exit codes verified (1 and 78) |
| Spec versioning | ad-hoc `if "x" in spec` | `spec_upgrade` chain keyed on `schema` | Loader is the only reader |
| Deploy-time version compare in JS | a semver library | 6-line numeric compare of `x.y.z` | No dependency; dashboard is framework-free |
| Directory-in-use detection | parsing `lsof` output | `/proc/*/{cwd,exe,fd,maps}` readlink scan | `lsof`/`fuser` may be absent on the VPS; `proc_list()` already shows the pattern |

**Key insight:** every dangerous operation in this phase already has a "half version" in the file (undo list, `as_user`, `backup_move`, `apt` flag). Generalise those; do not introduce a parallel mechanism.

## Runtime State Inventory

> Cleanup is a removal/migration phase. After every file in the repo is updated, what runtime state still references the old things? Live values could not be read (no ssh); items marked "verify" must be confirmed read-only by the owner or by the `leftovers` command before any removal.

| Category | Items Found | Action Required |
|----------|-------------|------------------|
| Stored data | App spec `/var/lib/vpsctl/apps/mailchecker.json` holds `adopt.from` (old dir) and `adopt.unit` (`mail-checker-api.service`) `[CITED: vps/PLAN.md:245, vpsctl:1436]`; state file has `adopted` timestamp `[CITED: vpsctl:2178-2179]`. MySQL DB `mail_checker` belongs to the live app and is untouched | **Data edit** in the cleanup job: set `adopt.from`/`adopt.unit` to `None` after the archive is verified. No DB change |
| Live service config | Old unit file `/etc/systemd/system/mail-checker-api.service`, stopped and disabled at cutover but file kept `[CITED: vps/PLAN.md:245]`; old vhost already moved to `/var/lib/vpsctl/backup/app-mailchecker-*/` by activate `[CITED: vpsctl:2118-2126]` | Trash the unit file; `daemon-reload` + `reset-failed`. Verify current `ActiveState`/`UnitFileState` via `leftovers` (hard block catches a surprise) |
| OS-registered state | systemd unit above; Linux user `mailchecker` and `/home/mailchecker` stay (only the project dir `pokemon_mail_checker` ~900 MB is in scope). `certbot` cert is per domain, unaffected `[CITED: vps/PLAN.md:245 "certbot renew --dry-run OK"]` | None beyond the unit. Do not remove the user or home (not requested) |
| Secrets/env vars | Old dir holds the original `.env` and possibly `.git` (secrets); live app uses copies in `shared/` (init copies, activate re-copies non-`.env` data; `shutil.copy2`) `[CITED: vpsctl:1882-1886, 2072-2078]` | Trash tarball must be 0600 in a 0700 dir; mention in the confirm dialog that it contains `.env`. Verify nothing symlinks into the old dir (block check does this) |
| Build artifacts | `/var/backups/vpsportal/baktest` (~70 KB, app deleted) `[CITED: vps/PLAN.md:276]`; `/var/lib/vpsctl/backup/*` (agent state backups incl. a 30 MB flashpanel agent binary) is a **different** area and out of scope | Trash `baktest`. Mention the other area in the plan as "not touched" |

**Nothing found in category "code strings to rename":** this phase renames nothing.

**PROJECT.md edit (CLEAN-03):** move "Finish post-FlashPanel cleanup" from Active to Validated (✓ with phase ref) and keep the existing "✓ FlashPanel removed" line; optionally update the "Còn lại" lines in `vps/PLAN.md`. Done by the executor only after the owner confirmed all three removals.

## Common Pitfalls

### Pitfall 1: Goldens that are not deterministic
**What goes wrong:** Flaky or machine-dependent fixtures.
**Why:** timestamps in release ids (`time.strftime`), `os.urandom` in `defer_stop` unit names, absolute temp root in every path, `nginx_http2_on()` shells out to the local `nginx -v` (1.18 here, ≥1.25.1 on the VPS prints `http2 on;`), `has_cert()` reads `/etc/letsencrypt`.
**How to avoid:** in-process harness with stubs and a normaliser (Pattern 1); fixtures for both http2 branches.
**Warning signs:** a fixture diff that mentions a date or `/tmp/…`.

### Pitfall 2: Baselining after the refactor
**What goes wrong:** Goldens prove nothing.
**How to avoid:** first plan = harness + fixtures from untouched code, committed alone; every later plan states which golden lines it expects to add.

### Pitfall 3: Lock deadlock via re-entrancy
**What goes wrong:** A job function opens a second fd on a lock its own process holds and blocks forever (`RuntimeMaxSec=3600`).
**How to avoid:** acquire only in `cmd__run`/`config_lock()` (config is never nested in itself); unit test that `job_app_ci_deploy` in DRY mode with locks held by the harness completes.

### Pitfall 4: Refusals that look like failures (and CI artifact overwrite)
**What goes wrong:** The 03:30 `backup-all` (heavy) makes a CI deploy refuse; a refusing CI request has already overwritten the first deploy's upload file (vpsctl:3476-3483).
**How to avoid:** pre-check before writing the upload; accept that a refused CI run fails the GitHub workflow (owner re-runs); `backup-all` refusal is reported by its systemd unit (timer is `Persistent=true`).

### Pitfall 5: "Restore" without re-test, and reload failures
**What goes wrong:** After restoring a bad file nobody re-runs `nginx -t`; `systemctl reload` can fail after a passing test and leave the new vhost on disk while nginx runs the old one.
**How to avoid:** restore → re-test (hard error if still failing) → reload; treat a non-zero reload as failure and roll back.

### Pitfall 6: Preflight that blocks the live site's own deploy
**What goes wrong:** `2 × MemoryMax + 150 MB` is ≈1.35 GB for a 600M cap; a 2 GB box running MySQL, nginx and the app likely has less `MemAvailable`, so mailchecker could no longer deploy (CORE-01 broken).
**How to avoid:** use the extra-instance formula; log the computed numbers in non-DRY runs; first real deploy after rollout is an owner-attended checkpoint; constants in one place.
**Warning signs:** preflight refusals on the first real deploy.

### Pitfall 7: Root running repo-controlled config
**What goes wrong:** `git -c safe.directory=* status` as root executes `core.fsmonitor` from the scanned repo (verified).
**How to avoid:** Pattern 4 fix; the AST guard test.

### Pitfall 8: Capturing the server id too late
**What goes wrong:** Reading `ctx.cur()` after any `await` (including `ask()` and `get()` in dialogs) races with navigation.
**How to avoid:** capture in the click handler before the first `await`; node test.

### Pitfall 9: Disk and CPU during a 900 MB archive on 1 vCPU
**What goes wrong:** gzip at default level saturates the only core and thrashes I/O; the live site slows.
**How to avoid:** `nice -n 19 ionice -c3 gzip -1`, heavy lock, disk preflight, `.part` file then `os.replace`, job unit already has `RuntimeMaxSec=3600`. First run only on owner confirmation.

### Pitfall 10: Hard-block self-reference
**What goes wrong:** D-05 would refuse `adopt-dir` because mailchecker's spec references it.
**How to avoid:** exempt the owning app's own `adopt.*`; all other references still block.

### Pitfall 11: Tests that cannot reach new env overrides
**What goes wrong:** `vpsctl()` through `fake-ssh` only forwards a fixed list of env vars: `['FAKE_SSH_MODE', 'FAKE_SSH_LOG', 'VPSCTL_STATE', 'VPSCTL_APPS_ROOT', 'VPSCTL_BACKUP_ROOT', 'VPSCTL_CI_AK']` (transport.php:91).
**How to avoid:** add any new override (unit dir, lock dir, allowed trash roots, mem/disk) to that list, or test those paths with direct `python3 vpsctl …` calls as the existing DRY tests do.

### Pitfall 12: Old agent behind a new dashboard
**What goes wrong:** New `?part=leftovers` against agent 0.8.2 returns `lệnh không hợp lệ`.
**How to avoid:** UI maps that error (and missing `types`) to the "agent cũ, chạy install-remote.sh" hint; redeploy the agent (pre-approved) before using the new UI.

### Pitfall 13: Spec JSON editor round-trip
**What goes wrong:** `editApp`/`saveSpec` send back `schema`/`runtime` from `app-get`; a validator that rejects or ignores them inconsistently corrupts the spec.
**How to avoid:** `app_validate` recomputes `runtime` from the python/static blocks and re-emits `schema`; add a round-trip test (golden fixture of the mailchecker-shaped spec: load → upgrade → validate → save → byte-identical renders).

## Code Examples

> Skeletons. Names/values marked NEW are recommendations; in-repo values are quoted in the sections above.

### Lock helper (stdlib; verified semantics)
```python
# Source: fcntl.flock semantics (docs.python.org/3.10/library/fcntl.html); release-on-SIGKILL verified locally
import errno, fcntl
LOCK_DIR = STATE_DIR + "/locks"          # NEW

class Busy(Fail):
    pass

def _lock_open(name):
    os.makedirs(LOCK_DIR, mode=0o700, exist_ok=True)
    return open(LOCK_DIR + "/" + name + ".lock", "a+")

def try_lock(name):
    """Giữ khóa tới khi đóng file/thoát tiến trình. Trả file đang giữ khóa; Busy nếu đang bị giữ."""
    f = _lock_open(name)
    try:
        fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as e:
        f.close()
        if e.errno in (errno.EAGAIN, errno.EACCES):
            raise Busy("Đang có thao tác khác chạy (%s)" % name)
        raise
    return f

def lock_names(kind, params, heavy):     # order matters: heavy -> app
    return (["heavy"] if heavy else []) + (["app-" + params[0]] if kind.startswith("app-") else [])
```

### Config transaction (shape; replaces the `undo`/`rollback_nginx` pair)
```python
class ConfigTxn:
    def __init__(self, test, reload_unit):   # test: callable raising Fail; reload_unit: "nginx" | "php8.3-fpm"
        self.steps = []                       # (path, backup_bytes_or_None, was_symlink_target)
    def write(self, path, text, mode=0o644): ...    # records previous bytes, then write_file(...)
    def link(self, path, target): ...
    def remove(self, path): ...                     # moves aside, records
    def rollback(self): ...                         # reverse order; then test() again; raise if still bad
    def apply(self):
        try:
            self.test()
            sh(["systemctl", "reload", self.reload_unit])      # never restart
        except Fail:
            self.rollback()
            raise

# usage inside job_app_activate
with config_lock():
    tx = ConfigTxn(nginx_test, "nginx")
    tx.write(vf, render_vhost(s, rel, port))
    ...
    tx.apply()
    after = site_probe(s)
    if worse(after, before):
        tx.rollback(); sh(["systemctl", "reload", "nginx"]); raise Fail("đã trả lại bản cũ")
```

### Capped runner
```python
# Verified manually: --wait --pipe prints "Finished with result: oom-kill" and exits 1 (systemd 249.11)
def run_capped(user, argv, env=None, cwd=None, mem="600M", check=True):
    base = ["systemd-run", "--wait", "--pipe", "--collect", "-p", "User=" + user, "-p", "MemoryMax=" + mem,
            "-p", "MemorySwapMax=0", "-p", "CPUWeight=20", "-p", "Nice=10", "-p", "OOMScoreAdjust=500"]
    if cwd:
        base += ["-p", "WorkingDirectory=" + cwd]
    e = ["env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "LC_ALL=C.UTF-8", "HOME=" + (env or {}).pop("HOME", "/tmp")]
    e += ["%s=%s" % kv for kv in (env or {}).items()]
    return sh(base + ["--"] + e + argv, check=check)       # DRY: sh() only prints the line
```

### Spec loader skeleton
```python
SPEC_SCHEMA = 2                                            # NEW (recommendation)

def spec_upgrade(d):                                       # pure, idempotent, never writes
    v = int(d.get("schema", 1))
    if v > SPEC_SCHEMA:
        raise Fail("khai báo schema %d mới hơn vpsctl (%d): cập nhật agent bằng install-remote.sh" % (v, SPEC_SCHEMA))
    if v == 1:
        d["runtime"] = "python" if d.get("python") else "static"
        d["schema"] = 2
    return d

def load_spec(name, strict=True): ...                      # app_spec()/all_specs()/cmd_apps/cmd_app_save/app_validate all call this
```

### Golden harness (module load works; verified)
```python
import importlib.machinery, importlib.util, os, contextlib, io
def load_vpsctl(tmp):
    os.environ.update(VPSCTL_STATE=tmp + "/st", VPSCTL_APPS_ROOT=tmp + "/srv", VPSCTL_BACKUP_ROOT=tmp + "/bak")
    ld = importlib.machinery.SourceFileLoader("vpsctl", ".../vps/agent/vpsctl")
    m = importlib.util.module_from_spec(importlib.util.spec_from_loader("vpsctl", ld)); ld.exec_module(m)
    m.has_cert = lambda d: False; m.nginx_http2_on = lambda: False; m.DRY = True
    return m
def capture(fn, *a):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        fn(*a)
    return buf.getvalue()
```

### Node chain test (feasibility verified with a probe)
```js
// vps/dashboard/tests/chain.test.mjs — Proxy fake DOM (see scratchpad probe), fetch mock records {url, id}
import { test } from 'node:test';
// set globalThis.document/location/CustomEvent/fetch, then: const apps = await import('../assets/js/apps.js');
// apps.initApps({ cur: () => cur, href: () => '#' }); flip cur after first act=job; await apps.deployChain('demo', {static:null}, {});
// assert every request id === 'srv-a' and no loadApps refresh while cur === 'srv-b'
```

## State of the Art

| Old Approach | Current Approach | When Changed | Impact |
|--------------|------------------|--------------|--------|
| `runuser -u user -- env -i … uv …` (no cap) | transient `systemd-run -p User= -p MemoryMax= --wait --pipe` | this phase | cap + OOM result in job log; goldens' `uv` lines change |
| Per-app/`apt` check by scanning job meta files (racy) | flock lock files | this phase | race-free, crash-safe |
| Ad-hoc `undo` list in `job_app_activate`, `nginx -t` only | `ConfigTxn` for nginx + php-fpm | this phase | restore is re-tested, reload failures handled |
| Raw JSON spec reads | `load_spec` + `SPEC_SCHEMA` | this phase | newer specs refused instead of silently stripped |

**Deprecated/outdated:** `job_app_adopt_cleanup` (moves the unit file to `BACKUP_DIR`, keeps the dir) is superseded by the trash flow; keep it working (`apppage.js:204,215` button) or re-point that button at `leftover-trash unit …`; planner's choice. Do not delete the job kind in this phase.

## Assumptions Log

| # | Claim | Section | Risk if Wrong |
|---|-------|---------|---------------|
| A1 | Typical live `MemAvailable` and mailchecker RSS/`MemoryMax` (cannot read the VPS); preflight constants (1.25×, 150 MB margin, 300 MB fallback) are first guesses | Pattern 8 | Preflight blocks real deploys (too strict) or admits OOM-risk deploys (too loose); calibrate from `metrics 24h` on first rollout |
| A2 | Old dir `/home/mailchecker/pokemon_mail_checker` still exists at ~900 MB and equals mailchecker's `adopt.from`; owner of it is user `mailchecker`, not `bibabibo` `[CITED: PLAN.md 2026-12-11]` | Runtime State Inventory | Disk/time estimates off; if the dir sits under a protected user's home, the never-flag guard would refuse CLEAN-02 |
| A3 | `mail-checker-api.service` is currently inactive and disabled | Pattern 7 | Hard block fires (correct), but plan assumes it will not |
| A4 | `systemd-run -p User=<app>` from a root job unit behaves like the verified user-manager runs (env, cwd, fd passing) | Pattern 4 | `uv` prepare fails on the first real deploy; mitigated by an owner-attended prepare checkpoint |
| A5 | `SPEC_SCHEMA = 2` with only `schema` + `runtime` is enough for CORE-02 | Pattern 2 | Planner may want a different v2 content; low cost to change |
| A6 | `types = ["static","python"]` and `drivers` identical for now; nothing visible to hide until Phase 3 | Pattern 9 | Verifier may expect a visible hidden type; mitigated by node test of `visibleTypes` |
| A7 | VPS nginx ≥ 1.25.1 (prints `http2 on;`) `[CITED: project memory vps-portal-project.md says nginx 1.30.4 from nginx.org]` | Pattern 1 | Only affects which golden branch mirrors production; both branches are covered |
| A8 | Heavy kinds list (Pattern 5) is acceptable to the owner, including `app-prepare` blocking another app's prepare | Pattern 5 | A refusal the owner finds annoying; easy to tune |
| A9 | `systemd-run --wait` prints the "Finished with result" lines for system-manager transient units the same as for user-manager ones | Pattern 4 | OOM message less clear in job log |

## Open Questions (RESOLVED)

1. **What are the live values of mailchecker's spec (`memory_max`, `adopt.from`, `adopt.unit`) and `state.adopted`?** RESOLVED: Plan 01-09 Task 1 reads them read-only right after the agent redeploy (`app-get mailchecker`, `leftovers`) and records them before anything is changed; no value is guessed.
   - What we know: PLAN.md says the adoption finished on 2026-12-11 and the old dir was ~900 MB under `/home/mailchecker/`.
   - What's unclear: current `memory_max`, exact `adopt.*`, whether the dir still exists.
   - Recommendation: planner adds a first read-only checkpoint after the agent redeploy: owner opens the app's Cài đặt JSON and the new "Còn sót" list; do not guess.
2. **Should `job_app_adopt_cleanup` stay as a separate button?**
   - Recommendation: keep it working; add the trash flow beside it; remove the duplicate only in Phase 01.1 when the app page is redone.
   - RESOLVED: decided as recommended — `job_app_adopt_cleanup` stays exactly as it is (Plan 01-07 gates it unchanged), the trash flow sits beside it (Plans 01-07, 01-12, 01-08), and de-duplication is deferred to Phase 01.1.
3. **Where should the "agent cũ" warning live?**
   - Recommendation: reuse `#srv-banner` (app.js:140) plus the server menu line; Phase 01.1/Phase 8 move it.
   - RESOLVED: Plan 01-02 Task 3 implements it in `#srv-banner` plus the server menu line, non-blocking, with the install-remote.sh update command.
4. **Owner-visible rollout order for the first real mailchecker deploy after the refactor.**
   - Recommendation: one `checkpoint:human-verify` plan at the end: redeploy agent (pre-approved) → read-only before/after diff of `apps`/`app-get mailchecker` JSON → owner-attended prepare+activate → rollback to previous → only then the three cleanup removals, one confirmation each.
   - RESOLVED: Plan 01-09 follows this order (redeploy, read-only diff, attended deploy/rollback/re-activation, then the old unit behind its own decision); Plans 01-10 (old directory) and 01-11 (baktest, final check) follow, one owner confirmation per removal.

## Environment Availability

| Dependency | Required By | Available | Version | Fallback |
|------------|------------|-----------|---------|----------|
| python3 | agent + tests | ✓ | 3.10.12 | — |
| php | unit.php gate | ✓ | 8.3.37 | — |
| node | chain test | ✓ | 26.14.0 (fnm) | skip JS test (not recommended) |
| nginx | `nginx -t` experiments, `render` helper | ✓ | 1.18.0 | goldens stub it |
| php-fpm8.3 | `-t` experiments | ✓ | 8.3 | — |
| systemd / systemd-run | cap experiments | ✓ | 249.11 (PID 1 systemd on WSL) | tests only print DRY lines |
| flock (util-linux) / fcntl | locks | ✓ | stdlib | — |
| tar 1.34, gzip 1.10, nice, ionice, runuser | trash, caps | ✓ | present locally; assumed on VPS | — |
| fuser / lsof | in-use check | ✓ locally | — | `/proc` scan is the plan (no dependency) |
| PyYAML | existing test uses `import yaml` in a heredoc | ✗ locally (`yaml` not found via command -v; the test passed) | — | existing test already passes; not needed by new work |
| Live VPS / ssh | VPS actions | not used by research | — | Owner confirmation per removal |

**Missing dependencies with no fallback:** none.
**Missing dependencies with fallback:** none relevant.

## Security Domain

`security_enforcement` is enabled (ASVS level 1, block on high) in `.planning/config.json`.

### Applicable ASVS Categories

| ASVS Category | Applies | Standard Control |
|---------------|---------|-----------------|
| V2 Authentication | no (unchanged: SSH key + sudoers allowlist) | existing |
| V3 Session Management | no | — |
| V4 Access Control | yes | New commands/job kinds only via `COMMANDS`/`JOB_KINDS` allowlist; PHP `RE_ARG`; agent resolves paths itself; protected-user guard |
| V5 Input Validation | yes | Regex for trash id (`^\d{8}-\d{6}-[A-Za-z0-9._-]{1,48}$`), leftover `type` enum, `RE_APP`; reject `..`; `realpath` equality; argv lists, no shell |
| V6 Cryptography | no | none added (sha256 helper exists) |
| V8 Data Protection | yes | Trash tarballs may contain `.env`: 0600 files in 0700 dir, 7-day purge, no values in logs |
| V12 Files/Resources | yes | `rm -rf --one-file-system`, no symlink/mount targets, tar extract only with our own archive and re-validated destination |

### Known Threat Patterns for this stack

| Pattern | STRIDE | Standard Mitigation |
|---------|--------|---------------------|
| Path traversal / arbitrary delete via cleanup id | Tampering | Opaque ids; re-detect rule match; allowlisted prefixes; `realpath`/symlink/mountpoint refusal |
| Tampered manifest sends restore to a sensitive path | Tampering/Elevation | Manifest in root-only dir; restore re-validates `original_path` with the same guard; refuse if exists |
| Symlink swap between check and `rm -rf` | Tampering | `lstat` + `realpath == path` immediately before, `rm` does not follow links, `--one-file-system` |
| Repo-controlled code executed as root (`git status` fsmonitor; `uv`/pip sdists) | Elevation | `-c core.fsmonitor=false`; `run_capped` as app user; AST guard test |
| Config landmine takes all sites down on next reload/boot | DoS | `ConfigTxn` restore + re-test; `php-fpm -t` for pools; no restart |
| Resource exhaustion by build/archive on 2 GB | DoS | cgroup caps, heavy lock, disk preflight, `nice`/`ionice` |
| Secrets retained in trash | Information disclosure | 0600/0700, 7-day purge, "Xoá ngay" with typed confirm |
| Concurrent CI + dashboard deploys clobber state | Tampering | per-app lock + pre-check before writing CI upload |

## Project Constraints (from CLAUDE.md)

From `.claude/CLAUDE.md` (project, checked in):
- Explain, communicate and write **commit messages in Vietnamese**.
- Keep English for command names, file names, variable names, code and technical terms.
- Practical consequences for plans: user-facing strings (dashboard text, agent `Fail(...)` messages, job logs) stay Vietnamese like the existing UI; commit messages are Vietnamese with the attribution trailer given by the harness.

Other binding constraints (PROJECT.md / STATE.md, treated as locked): live sites must not be interrupted (reload, not restart); all VPS changes except `install-remote.sh srv143` need the owner's confirmation, one at a time; user `bibabibo` untouched; vpsctl stays stdlib-only and single-file; dashboard stays framework-free PHP + vanilla JS; UI work here uses the current design system (restyled in Phase 01.1). Project skill `design-taste-frontend` (`.agents/skills`) targets marketing-site design and does not apply to this phase.

## Sources

### Primary (HIGH confidence)
- Live source read this session: `vps/agent/vpsctl` (lines cited inline), `vps/dashboard/index.php`, `assets/js/{apps,core,manage,apppage,app,overview}.js`, `lib/{bootstrap,transport}.php`, `tests/{unit.php,fake-ssh}`
- `.planning/{PROJECT,REQUIREMENTS,STATE,ROADMAP}.md`, phase `01-CONTEXT.md`, `research/{SUMMARY,ARCHITECTURE,PITFALLS}.md`, `vps/PLAN.md` (leftover history)
- Local experiments (scratchpad): DRYRUN activate/prepare logs; Python module import + stubs; `flock` SIGKILL release; `systemd-run --wait --pipe` OOM + file stdio on systemd 249.11; `nginx -t` exit 1; `php-fpm8.3 -t` exit 78/0; git `core.fsmonitor` execution and `-c` override; node fake-DOM import and the CORE-08 reproduction; `php unit.php` = 114 passed
- https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html — `--wait` (232), `--pipe` (235), `--collect` (236), `--working-directory` (240), exit status propagated from the service
- https://packages.ubuntu.com/jammy/systemd — 249.11-0ubuntu3.23
- https://docs.python.org/3.10/library/fcntl.html — `flock`, `LOCK_NB`, `OSError` EACCES/EAGAIN

### Secondary (MEDIUM confidence)
- https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html — MemoryMax/MemoryHigh/MemorySwapMax/CPUWeight/IOWeight/TasksMax (docs do not state what `MemorySwapMax=0` does; behaviour assumed standard cgroup v2 `memory.swap.max`)
- https://github.blog/2022-04-12-git-security-vulnerability-announced/ and web search on CVE-2022-24765 / CVE-2022-29187 (fsmonitor class, `safe.directory`)

### Tertiary (LOW confidence)
- Numeric preflight constants and typical live RAM (Assumptions A1)

## Metadata

**Confidence breakdown:**
- Standard stack: HIGH — stdlib + system tools verified locally on the same systemd version as jammy.
- Architecture: HIGH for agent mechanics and call-site audit; MEDIUM for leftover rule interpretation (CONTEXT wording ambiguous) and schema v2 content.
- Pitfalls: HIGH — most reproduced locally (CORE-08, fsmonitor, flock, OOM); preflight threshold risk is reasoned, not measured.

**Research date:** 2026-12-12
**Valid until:** 2027-01-11 for code facts (changes only when vpsctl changes); live-state claims (Assumptions A1-A3) expire at the first read of the real VPS.
