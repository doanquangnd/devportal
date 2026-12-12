---
phase: 01-cleanup-and-agent-foundation
plan: 05
subsystem: agent
tags: [vpsctl, nginx, php-fpm, config-transaction, flock, rollback, python-unittest, core-03]
status: complete

requires:
  - phase: 01-cleanup-and-agent-foundation
    provides: "01-01 golden harness (DRY activate output must stay byte-identical); 01-03 load_spec; 01-04 _lock_open / try_lock (config lock is the innermost lock after heavy -> app)"
provides:
  - "config_lock(timeout=120): flock on STATE_DIR/locks/config.lock, polled every 0.2 s, Fail on timeout; no-op in DRY; innermost, never nested"
  - "ConfigTxn(test, reload_unit): write / link / move_aside / apply / rollback with per-step undo in reverse order, re-test after restore, reload only; events list for ordering tests"
  - "php_fpm_test(v) and PHP_ETC / PHP_SBIN constants; RUN_PATH constant used by run(); m._real_run kept by the harness"
  - "All six audited generated-config sites go through ConfigTxn under config_lock: job_php_tune, job_app_activate, job_app_ssl, job_monitor_install, job_app_delete; cmd_svc nginx takes the same lock"
affects: [01-06, 01-07, phase-05]

actuals:
  tokens: 10800
  tasks: 3
  commits: 5

plan_head_before: 2f724738db540c09d7392c0d6a6d117dcb71d99a
plan_head_after: 446fac1b331f055ba0a3df54b00122f17a535353

tech-stack:
  added: []
  patterns:
    - "One transaction per generated-config change: write (atomic tmp + os.replace) -> test -> reload; any failure restores every touched path and re-tests the restored tree"
    - "Undo state is captured per step before the step runs, so two writes to one path, or a move followed by a write, unwind correctly in reverse"
    - "config_lock held from first write through reload and (for activate) the post-reload probe and its rollback"

key-files:
  created: []
  modified:
    - vps/agent/vpsctl
    - vps/agent/tests/test_agent.py
    - vps/agent/tests/vpsctl_harness.py

key-decisions:
  - "config_lock is a no-op when DRY: DRY writes nothing, so it must not demand write access to STATE_DIR (unit.php and the goldens run DRY with default state paths)"
  - "Undo is recorded per step (not per path on first touch): the final bytes are still the pre-transaction ones, and a move_aside followed by a write on the same path also unwinds correctly"
  - "job_app_delete moves the enabled link and the available file to distinct backup names (en-/av- prefix); the old backup_move used one basename for both, so the second move overwrote the first and the symlink could not be restored"
  - "ConfigTxn.apply does not print the tool output itself; callers that wrap the Fail (activate) say(str(e)) first, others let the Fail message reach the job log"
  - "PHP_ETC / PHP_SBIN constants added so job_php_tune can be exercised against a temp tree; printed paths are unchanged"

patterns-established:
  - "Any new code path that writes nginx or php-fpm config builds a ConfigTxn inside `with config_lock():` and calls apply(); never write_file + nginx -t by hand"
  - "Real tool wrappers (nginx_test, php_fpm_test) are tested with fake executables on RUN_PATH and a call log, not by stubbing the wrapper"

requirements-completed: [CORE-03]

coverage:
  - id: D1
    description: "A config that fails nginx -t / php-fpm<v> -t is never left installed: every touched file is restored (or removed if new, or moved back), the restored tree is re-tested, and the job fails with the tool output"
    requirement: "CORE-03"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#ConfigGuard (28 tests: restore bytes and mode, new file removed, link and move_aside undone, still-failing-after-restore reported, event order write/test/restore reverse/test, two writes to one path)"
        status: pass
      - kind: unit
        ref: "test_agent.py#ConfigGuard.test_real_nginx_test_restores_with_failing_fake_binary, test_real_php_fpm_test_restores_with_failing_fake_binary, test_php_tune_installs_nothing_broken (real nginx_test / php_fpm_test against failing fake binaries on RUN_PATH, call log shows test then re-test)"
        status: pass
    human_judgment: false
  - id: D2
    description: "Apply is reload-only: reload failure rolls back, re-tests and reloads the restored config; no restart anywhere in the transaction"
    requirement: "CORE-03"
    verification:
      - kind: unit
        ref: "test_agent.py#ConfigGuard.test_reload_failure_rolls_back_and_reloads_again, test_every_recorded_systemctl_call_is_reload, test_successful_apply_tests_once_then_reloads_only"
        status: pass
    human_judgment: false
  - id: D3
    description: "Activate, app SSL, monitor install, app delete and svc nginx are serialized by config_lock and transactional; DRY activate output is byte-identical to the baseline"
    requirement: "CORE-03"
    verification:
      - kind: unit
        ref: "test_agent.py#ConfigGuard (activate test failure, adopted vhost moved back, post-reload probe worse, lock held until probe done, ssl with and without previous vhost, monitor batch restore and single test/reload, delete abort before destructive steps, svc lock held and timeout)"
        status: pass
      - kind: golden
        ref: "vps/agent/tests/test_golden.py (dry-activate-*.txt, diff against acdd003 empty)"
        status: pass
      - kind: integration
        ref: "php vps/dashboard/tests/unit.php (124 pass, includes the DRY app-delete check)"
        status: pass
    human_judgment: true
    rationale: "Behaviour against the real nginx, php-fpm and systemd on the VPS (a deliberately broken vhost, reload of live sites) is only exercised by the later live check; this plan is local-only and used fake binaries"
---

# Phase 1 Plan 05: Config transaction guard Summary

**Every generated nginx and php-fpm config write now goes through one ConfigTxn under a global config flock: write, test, reload only, and on any failure the files are restored, the restored tree is re-tested, and the job fails with the tool output.**

## Performance

- **Duration:** about 25 min of execution (start time was not captured at the beginning of the run)
- **Completed:** 2026-12-12T13:46Z
- **Tasks:** 3 (1 tracer, 2 TDD)
- **Commits:** 5 (2 feat + 1 tracer feat, 2 test RED)
- **Files changed:** 3 (`vpsctl`, `test_agent.py`, `vpsctl_harness.py`)

## Accomplishments

- `config_lock`, `ConfigTxn`, `php_fpm_test`, `RUN_PATH`, harness `_real_run`: the tracer was proven with the real `nginx_test` and `php_fpm_test("8.3")` against failing fake executables placed first on `RUN_PATH` (call log shows exactly test then re-test, no systemctl verb but reload).
- `job_php_tune` no longer leaves a pool that fails `php-fpm -t` on disk (the landmine from RESEARCH): bad pool restored or removed, `reload` only.
- `job_app_activate` replaced its `undo` list and nested `rollback_nginx` with one `ConfigTxn` under `config_lock`, held through the post-reload probe; a worse probe rolls back, reloads the old config again, stops the new unit and raises "đã trả lại bản cũ". DRY activate goldens unchanged.
- `job_app_ssl` is transactional (a new vhost with a failing test is now removed instead of left).
- `job_monitor_install` writes the logformat and every app vhost in one transaction (one test, one reload) and restores the whole batch on failure (before, earlier vhosts stayed changed).
- `job_app_delete` moves the vhost aside in a transaction; a failing test puts it back and aborts before the release dir, spec or user is touched.
- `cmd_svc` start/restart/reload of nginx takes the same lock before `nginx -t`.
- Python suite 80 -> 109 tests (28 in `ConfigGuard`), PHP gate 124/0, goldens unchanged since `acdd003`.

## Task Commits

1. **Task 1 (tracer): config_lock, ConfigTxn, php tune** - `7019b76` (feat)
2. **Task 2 (tdd): RED** - `e58cf8b` (test); **GREEN** - `42dfc4d` (feat): activate and ssl through ConfigTxn
3. **Task 3 (tdd): RED** - `090d9c3` (test); **GREEN** - `446fac1` (feat): monitor install, app delete, svc nginx

Tracer gate: tracer `<verify>` is automated-only and was re-run after the commit (suite green) before expansion.

## Files Created/Modified

- `vps/agent/vpsctl` - `RUN_PATH`, `config_lock`, `ConfigTxn`, `php_fpm_test`, `PHP_ETC` / `PHP_SBIN`, `import stat`; five job sites and `cmd_svc` rewritten; `rollback_nginx` removed
- `vps/agent/tests/test_agent.py` - `class ConfigGuard` (28 tests)
- `vps/agent/tests/vpsctl_harness.py` - `m._real_run`

## Decisions Made

See `key-decisions` above.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] app delete backup names collided**
- **Found during:** Task 3 (test design)
- **Issue:** the plan said to move the enabled link and the available file into the backup dir "like `backup_move`", which keeps each file's basename. Both are called `vpsportal-<app>.conf`, so the second move overwrote the first and a rollback could not restore the symlink.
- **Fix:** `move_aside` destinations are `en-vpsportal-<app>.conf` and `av-vpsportal-<app>.conf` (same convention as the adopt vhost backup). The printed message stays `▸ chuyển <path> → <dir>/`.
- **Files modified:** `vps/agent/vpsctl`, `vps/agent/tests/test_agent.py`
- **Commit:** `446fac1`

**2. [Rule 3 - Blocking] job_php_tune paths were absolute and untestable**
- **Found during:** Task 1
- **Issue:** `/etc/php` and `/usr/sbin/php-fpm<v>` were literals, so a test of `job_php_tune` would have written to the real system.
- **Fix:** module constants `PHP_ETC` and `PHP_SBIN` (same values, same printed paths); tests point them at a temp tree.
- **Files modified:** `vps/agent/vpsctl`
- **Commit:** `7019b76`

**3. [Rule 2 - Missing critical] config_lock must not require write access in DRY**
- **Found during:** Task 1 design
- **Issue:** `_lock_open` creates `STATE_DIR/locks`; DRY runs (goldens, unit.php) use default or temp state paths and write nothing, so demanding the lock would fail them for no safety gain.
- **Fix:** `config_lock` yields immediately when `DRY`.
- **Commit:** `7019b76`

**Other notes**

- Behaviour change in `job_php_tune` DRY output: when `/usr/sbin/php-fpm<v>` exists locally, the old `$ php-fpm<v> -t` line is not printed any more (apply skips the test in DRY, as for activate). No golden or unit.php check covers it.
- `SVC_LOCK_WAIT` / `CONFIG_LOCK_WAIT` module constants added so the svc timeout can be shortened in a test; `config_lock` keeps the `timeout=120` signature.

**Total deviations:** 3 auto-fixed (1 bug, 1 blocking, 1 critical). **Impact:** all additive; goldens untouched.

## Issues Encountered

- One `php vps/dashboard/tests/unit.php` run reported 123 pass / 1 fail on the line `metrics 1h: 61 mốc, có RAM + mẫu mới nhất`; 3 immediate reruns and the final state were 124/0. It is the same kind of intermittent failure noted in Plan 01-04, in the metrics area this plan does not touch (likely time-dependent). Recorded, not chased.
- `jq` is not installed here, so roadmap/state query outputs were inspected directly.

## Known Stubs

None.

## Threat Flags

None. No new endpoint, auth path or schema; the plan adds a flock file `STATE_DIR/locks/config.lock` (0700 dir) and restricts how generated config reaches nginx and php-fpm.

## User Setup Required

None. The agent change reaches the VPS only through the pre-approved `install-remote.sh srv143` redeploy, which this plan did not run (local-only, no ssh, no reload of local nginx/php-fpm).

## For later plans / the live check

- Live check candidate (needs owner confirmation per STATE.md, not done here): on a non-critical app, activate with a deliberately broken vhost render and confirm the previous vhost is back, `nginx -t` passes, and `journalctl -u nginx` shows reload and no restart.
- `job_flashpanel_remove` and its own `nginx -t` (and mysql/sshd/redis/pg configs) stay out of scope per the plan; Phase 5 per-app PHP-FPM pools should use `ConfigTxn(php_fpm_test(v), "php<v>-fpm")` under `config_lock`.

## Next Phase Readiness

CORE-03 is implemented and test-proven locally. Ready for Plan 01-06.

## Self-Check: PASSED

- `vps/agent/vpsctl`, `vps/agent/tests/test_agent.py`, `vps/agent/tests/vpsctl_harness.py`: present
- Commits `7019b76`, `e58cf8b`, `42dfc4d`, `090d9c3`, `446fac1`: present in history
- Python suite 109 OK, `php vps/dashboard/tests/unit.php` 124/0, golden diff against `acdd003` empty
