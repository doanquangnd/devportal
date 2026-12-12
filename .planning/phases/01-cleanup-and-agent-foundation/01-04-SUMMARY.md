---
phase: 01-cleanup-and-agent-foundation
plan: 04
subsystem: agent
tags: [vpsctl, flock, locks, deploy-marker, ci-deploy, python-unittest, node-test, core-05]

requires:
  - phase: 01-cleanup-and-agent-foundation
    provides: "01-01 golden harness + single PHP gate; 01-02 deployChain pinned to the clicked server; 01-03 load_spec / agent_caps"
provides:
  - "try_lock / lock_names / lock_precheck / Busy: flock files heavy.lock and app-<name>.lock in STATE_DIR/locks, taken only in cmd__run, pre-checked in cmd_job_start and cmd_ci"
  - "JOB_KINDS third field = heavy (apt kinds + node/uv install + app-prepare, app-ci-deploy, app-backup, backup-all, app-restore)"
  - "ci_upload_path(name, sha) = <app>-<sha12>.upload.tar.gz, pre-check before the artifact is written, file removed when job-start fails"
  - "Per-app deploy marker covering the whole dashboard chain (owner-directed): deploy_acquire / deploy_release / deploy_marker, TTL 2400 s, chain token @dc.<16 hex>, commands deploy-hold and deploy-release, routes deploy-hold / deploy-release in the dashboard"
affects: [01-05, 01-07, 01-09, 01-12, phase-02]

actuals:
  tokens: 17250
  tasks: 3
  commits: 6

plan_head_before: aa7bb8ab7fba69ef730031232be31a97d9677a3d
plan_head_after: 71d0b791641e0c7a02d48945b55f723ed9d64ac8

tech-stack:
  added: []
  patterns:
    - "Kernel-released flock for job mutual exclusion; acquired only in cmd__run, non-reentrant, order heavy then app"
    - "Short separate flock (deploy-<app>.mark.lock) around read-modify-write of a TTL marker file, never nested, never held across other calls"
    - "Chain token travels as the LAST argument (@dc.<hex16>), split off by split_chain_token before parameter validation, so job params and titles never contain it"

key-files:
  created:
    - vps/dashboard/tests/deploy-lock.test.mjs
  modified:
    - vps/agent/vpsctl
    - vps/agent/tests/test_agent.py
    - vps/dashboard/assets/js/apps.js
    - vps/dashboard/index.php
    - vps/dashboard/lib/bootstrap.php
    - vps/dashboard/tests/unit.php

key-decisions:
  - "Owner decision (STATE.md, plan-checker override 2026-12-12): CORE-05 covers the WHOLE dashboard deploy chain in Phase 1; the plan's 'Known limit' (defer to Phase 2) is superseded by an agent-side per-app deploy marker"
  - "Marker TTL 2400 s: above the 1800 s RuntimeMaxSec of the local build plus upload; every chain step refreshes it, so only an abandoned chain waits it out"
  - "Chain steps (app-prepare, app-activate, app-upload, app-ci-deploy) carry a token; any other app-* job, a tokenless caller, a CI push or a second chain is refused with 'Đang có thao tác khác chạy (deploy app <name>)' while a live marker of another token exists; tokenless legacy callers set no marker"
  - "deploy-hold runs first in every dashboard chain (also resume-build and activate-only chains that start without prepare), and probes the app flock so a hold cannot start while a job of that app is running"
  - "cmd__run closes its flocks and releases/refreshes the marker BEFORE writing <id>.exit, so the next step of a chain (which fires as soon as the dashboard sees .exit) never meets the previous step's lock"

patterns-established:
  - "Any new deploy-like step that runs between jobs must call deploy_acquire (with token) or deploy_check (without) before doing work"
  - "A dashboard chain that stops before activate must POST deploy-release for its token in the same finally block that frees the running flag"

requirements-completed: [CORE-05]

coverage:
  - id: D1
    description: "A second job for a busy app and a second heavy job are refused immediately (job-start pre-check and authoritative cmd__run lock), in-process and across processes; locks released by the kernel on SIGKILL; no self-deadlock in job_app_ci_deploy -> prepare -> activate"
    requirement: "CORE-05"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#Locks (12 tests: refusal, cross-process _run, heavy flags, lock order, SIGKILL release, deadlock thread)"
        status: pass
    human_judgment: false
  - id: D2
    description: "CI deploy refused before its artifact is written when app/heavy lock or a deploy chain is busy; uploads stored per commit; upload removed when job-start fails"
    requirement: "CORE-05"
    verification:
      - kind: unit
        ref: "test_agent.py#Locks.test_ci_deploy_refused_before_upload_written_when_app_busy, test_ci_upload_path_is_per_commit, test_ci_deploy_job_reads_and_removes_the_per_commit_upload; #DeployMarker.test_ci_deploy_is_refused_mid_chain_before_upload_is_written"
        status: pass
    human_judgment: false
  - id: D3
    description: "Whole-chain deploy lock (owner-directed): a second deploy of the same app is refused from prepare through local build and upload to activate; the marker expires; a failed or abandoned chain releases it"
    requirement: "CORE-05"
    verification:
      - kind: unit
        ref: "test_agent.py#DeployMarker (25 tests: gap between jobs, upload/CI/other jobs refused, expiry, refresh, corrupt file, release on prepare/activate/job-start failure, token not in params, .exit after locks free, CLI processes)"
        status: pass
      - kind: unit
        ref: "vps/dashboard/tests/deploy-lock.test.mjs (13 tests: hold first, one token across steps, refused hold does nothing, release on build/upload/prepare failure, no release after activate, second deployChain blocked mid-build, server pinned)"
        status: pass
      - kind: integration
        ref: "php vps/dashboard/tests/unit.php (124 pass: deploy-hold / second chain / app-upload / job-start refused through the real agent, release by token)"
        status: pass
    human_judgment: true
    rationale: "Real sequencing against systemd-run jobs, a real browser tab and a real CI push on the VPS is only exercised by Plan 01-09's live check (see 'For the 01-09 executor')"
---

# Phase 1 Plan 04: Locks and whole-chain deploy marker Summary

**One heavy job and one job per app at a time via kernel-released flock files, plus an owner-directed per-app deploy marker that keeps a second deploy out from the first prepare to the end of activate, including the local build and the upload.**

## Performance

- **Duration:** about 15 min of execution
- **Started:** 2026-12-12T13:18:07Z
- **Tasks:** 3 (the plan's 2 + the owner-directed whole-chain lock)
- **Commits:** 6 (3 feat, 2 test RED, 1 feat dashboard)
- **Files changed:** 7 (1 created)

## Accomplishments

- `try_lock` / `lock_names` / `lock_precheck`: `cmd_job_start` refuses with "Đang có thao tác khác chạy (app demo)" before any job file exists; `cmd__run` takes the real locks (heavy then app) and a lost race fails that job with the same message, exit code 1. Both racy job-meta scans are gone (`running_jobs()` is now used only by the definition and the old-job cleanup loop).
- Heavy flag promoted in `JOB_KINDS` (apt kinds, node/uv install, app-prepare, app-ci-deploy, app-backup, backup-all, app-restore); invariant test pins every entry as a 3-tuple with a bool.
- CI: `lock_precheck` before stdin is read, per-commit `ci_upload_path`, upload removed when job-start fails.
- Owner-directed whole-chain lock (see Deviations): deploy marker file with owner token and TTL, `deploy-hold` / `deploy-release` commands and dashboard routes, token threaded through prepare, app-upload and activate, release on every way a chain can end.
- Golden fixtures unchanged (diff against `acdd003` empty); `php vps/dashboard/tests/unit.php` passes (124); Python suite 80 tests; node suite 26 tests.

## Task Commits

1. **Task 1 (tracer): flock helper, pre-check, authoritative lock in cmd__run** - `f8c7b54` (feat)
2. **Task 2 (tdd): RED** - `0bac7b9` (test); **GREEN** - `883bb63` (feat): heavy flags, CI pre-check, per-commit upload
3. **Task 3 (owner-directed, tdd): RED** - `f759ab8` (test); **GREEN agent** - `46caebc` (feat); **dashboard** - `71d0b79` (feat)

## Files Created/Modified

- `vps/agent/vpsctl` - lock helper, heavy flags, `ci_upload_path`, deploy marker, token split, `deploy-hold` / `deploy-release`, `cmd__run` ordering
- `vps/agent/tests/test_agent.py` - `Locks` (12) and `DeployMarker` (25) classes
- `vps/dashboard/assets/js/apps.js` - `newChainToken`, hold first, token on every step, release in `finally`
- `vps/dashboard/index.php`, `lib/bootstrap.php` - `deploy-hold` / `deploy-release` routes, `chain` on `job` and `app-upload`, `RE_CHAIN`
- `vps/dashboard/tests/deploy-lock.test.mjs` (new), `tests/unit.php` - node and PHP-through-agent checks

## Decisions Made

See `key-decisions` above. The marker is agent-side so it also blocks CI pushes and other browser tabs, which a dashboard-only flag could not.

## Deviations from Plan

### Owner-directed deviation

**1. [Owner decision - supersedes Task 2 "Known limit"] Whole-chain deploy lock in Phase 1**
- **Source:** `.planning/STATE.md`, "Phase 1, plan-checker override 2026-12-12", and the dispatch prompt.
- **Plan said:** document that the dashboard chain prepare -> build -> upload -> activate is not covered between jobs; Phase 2's single deploy job would fix it.
- **Done instead:** per-app deploy marker (`STATE_DIR/locks/deploy-<app>.json`: token, kind, start, expires), set by `deploy-hold` at the start of every dashboard chain (and by the first prepare/activate), checked by job-start, `_run`, app-upload, `deploy-hold` and CI, refreshed by each step, released when activate or ci-deploy finishes (any exit code), when prepare fails, when job-start cannot launch, or by `deploy-release` from the dashboard `finally` when the chain stops early. TTL 2400 s so a closed browser cannot wedge an app. The marker uses its own short flock (`deploy-<app>.mark.lock`), so the plan's rule "app/heavy locks only in `cmd__run`, non-reentrant" is kept.
- **Behaviour added beyond the plan:** every other `app-*` job (init, ssl, backup, restore, delete...) is also refused while another chain's marker is live; tokenless legacy callers set no marker but honour one.
- **Files:** `vps/agent/vpsctl`, `vps/agent/tests/test_agent.py`, `vps/dashboard/{assets/js/apps.js,index.php,lib/bootstrap.php,tests/deploy-lock.test.mjs,tests/unit.php}`
- **Commits:** `f759ab8`, `46caebc`, `71d0b79`

### Auto-fixed Issues

**2. [Rule 3 - Blocking] unit.php DRY runs had no writable state dir**
- **Found during:** Task 1 verification
- **Issue:** two existing `_run ... php-install / mysql-tune` DRY checks in `vps/dashboard/tests/unit.php` ran with the default `/var/lib/vpsctl`; `cmd__run` now creates `STATE_DIR/locks` and failed with PermissionError.
- **Fix:** pass `VPSCTL_STATE=$st` (the temp state dir already in that test) to those two shell calls.
- **Files modified:** `vps/dashboard/tests/unit.php` (not listed in the plan's files_modified)
- **Commit:** `f8c7b54`

**3. [Rule 1 - Race] `.exit` written while the job still held its locks**
- **Found during:** Task 3 design
- **Issue:** the dashboard sends the next chain step as soon as it sees `<id>.exit`; with the lock held until process exit, the next `job-start` could meet the previous step's flock for a few milliseconds and be refused spuriously.
- **Fix:** `cmd__run` closes its flocks and runs `deploy_finish` before writing `.exit` (test `test_exit_file_appears_only_after_locks_are_free`). The locks are still held for the whole job function; only the tail of the process after the job is no longer covered.
- **Commit:** `46caebc`

**Total deviations:** 1 owner-directed, 2 auto-fixed (1 blocking, 1 race). **Impact:** all additive; golden fixtures untouched.

## Issues Encountered

- One `php vps/dashboard/tests/unit.php` run reported "123 passed, 1 failed" right after an unrelated edit; the failing line was not captured and 14 later runs (and every run in the final state) were 124/0. Not reproduced, so recorded rather than chased; the previous suite was 116/0 before this plan.
- `jq` is not installed here, so the roadmap/state query outputs were inspected directly.

## Known Stubs

None.

## Threat Flags

| Flag | File | Description |
|------|------|-------------|
| threat_flag: new_command | vps/agent/vpsctl | `deploy-hold` / `deploy-release` are new root-run commands reachable by the panel key; arguments are validated (`RE_APP`, `RE_CHAIN`) and they only touch files under `STATE_DIR/locks` (0700). A holder can wedge an app for at most `DEPLOY_TTL` (40 min); the CI key cannot call them (its `command=` allows only buildenv/deploy). |
| threat_flag: new_route | vps/dashboard/index.php | `?act=deploy-hold` / `?act=deploy-release` behind the same Origin + token checks as the other POST routes; `chain` validated by `RE_CHAIN`. |

## User Setup Required

None. The agent change reaches the VPS only through the pre-approved `install-remote.sh srv143` redeploy, which this plan did not run (local-only). Dashboard and agent must be deployed together: an old agent returns "lệnh không hợp lệ" for `deploy-hold`, so a new dashboard against an old agent stops every deploy chain at the first step with that message.

## For the 01-09 executor (live check, Task 2 step 4)

In addition to the planned checks, try a second deploy of the same app while the first is in each phase and expect "Đang có thao tác khác chạy (deploy app <name>)" every time:

1. during `app-prepare` (flock message `app <name>` is also acceptable here),
2. during the local build (no job runs on the VPS then; only the marker protects it) - from a second browser tab and from a `ci <app> "deploy <sha>"` push,
3. during `app-upload`,
4. during `app-activate`,
5. then after the chain ends (success and a deliberately failed build): a new deploy starts immediately (marker released), and `ls /var/lib/vpsctl/locks/` shows no `deploy-<app>.json`.

Use a non-critical app, not mailchecker, for the build-failure case; one change at a time with owner confirmation per STATE.md.

## Next Phase Readiness

Plan 01-05 (config lock) can add `config.lock` as the innermost lock after heavy -> app in `lock_names` consumers; Plans 01-07 and 01-12 reuse `try_lock` / `lock_precheck` for leftover jobs and should call `deploy_check(app)` for any job that touches an app's files.

## Self-Check: PASSED
