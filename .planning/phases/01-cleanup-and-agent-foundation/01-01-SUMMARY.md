---
phase: 01-cleanup-and-agent-foundation
plan: 01
subsystem: testing
tags: [python-unittest, golden-tests, vpsctl, nginx, systemd, php-gate]

requires:
  - phase: none
    provides: vpsctl 0.8.2 at de860ea (code under test, unchanged)
provides:
  - In-process Python harness that loads the unmodified vpsctl with DRY=True and a stubbed run()
  - 15 normalized golden fixtures (5 render, 10 DRY log) plus render.sha256 pin
  - php vps/dashboard/tests/unit.php now also runs the agent unittest suite and node --test
affects: [01-02, 01-03, 01-04, 01-05, 01-06, 01-07, 01-08, 01-09, 01-10, 01-11, 01-12, 01-13]

actuals:
  tokens: 11950
  tasks: 2
  commits: 2

plan_head_before: f7392fc8b924c375cef0ae3c7708cd0b74994151
plan_head_after: acdd003b9dda0a4f1121b83e658170171399f9e6

tech-stack:
  added: []
  patterns:
    - "Golden capture: SourceFileLoader import of vpsctl, env-redirected paths, run() recorder, normalize() of tmp root / timestamps / random suffix / hostname"
    - "Fixture policy: dry-*.txt regenerated only with UPDATE_GOLDEN=1, render-*.txt only with UPDATE_RENDER_GOLDEN=1 and pinned by render.sha256"

key-files:
  created:
    - vps/agent/tests/vpsctl_harness.py
    - vps/agent/tests/test_golden.py
    - vps/agent/tests/golden/render.sha256
    - vps/agent/tests/golden/render-vhost-http.txt
    - vps/agent/tests/golden/render-vhost-ssl-http2.txt
    - vps/agent/tests/golden/render-vhost-ssl-nohttp2.txt
    - vps/agent/tests/golden/render-vhost-static-only.txt
    - vps/agent/tests/golden/render-unit-python.txt
    - vps/agent/tests/golden/dry-activate-first.txt
    - vps/agent/tests/golden/dry-activate-flip.txt
    - vps/agent/tests/golden/dry-activate-rollback.txt
    - vps/agent/tests/golden/dry-activate-same.txt
    - vps/agent/tests/golden/dry-activate-static-only.txt
    - vps/agent/tests/golden/dry-activate-adopt.txt
    - vps/agent/tests/golden/dry-prepare-python.txt
    - vps/agent/tests/golden/dry-prepare-uvsync.txt
    - vps/agent/tests/golden/dry-prepare-static-copy.txt
    - vps/agent/tests/golden/dry-ci-deploy.txt
  modified:
    - vps/dashboard/tests/unit.php

key-decisions:
  - "Release ids and the tmp root are normalized in render fixtures as well (<TS>-abc1234, <ROOT>), so no fixture contains a YYYYmmdd-HHMMSS value or a /tmp path"
  - "The suite writes a missing fixture never; only the two explicit env switches write, each limited to its own prefix"
  - "Fixtures and the extended test_golden.py landed in one commit (acdd003) so the suite is green at every commit"

patterns-established:
  - "Later plans that change DRY output must regenerate dry-*.txt with UPDATE_GOLDEN=1 and state the expected delta; render-*.txt must not change in Phase 1"

requirements-completed: [CORE-01]

coverage:
  - id: D1
    description: "Golden harness over unmodified vpsctl 0.8.2 (render + DRY activate/prepare/CI deploy), deterministic and discriminating"
    requirement: "CORE-01"
    verification:
      - kind: unit
        ref: "PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s vps/agent/tests (17 tests)"
        status: pass
    human_judgment: false
  - id: D2
    description: "Single PHP gate also runs the Python suite and node --test"
    requirement: "CORE-01"
    verification:
      - kind: integration
        ref: "php vps/dashboard/tests/unit.php (116 pass, 0 fail)"
        status: pass
    human_judgment: false

duration: 8min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 01: Golden regression net for vpsctl Summary

**In-process Python golden harness over the untouched vpsctl 0.8.2 (5 sha-pinned render fixtures, 10 DRY activate/prepare/CI-deploy logs) wired into the single PHP gate together with `node --test`.**

## Performance

- **Duration:** about 8 min
- **Completed:** 2026-12-12
- **Tasks:** 2 (1 tracer, 1 auto/tdd)
- **Commits:** 2 task commits (measured from the ledger, base f7392fc)

## Accomplishments

- `vpsctl_harness.py` loads the real `vps/agent/vpsctl` through `SourceFileLoader` with `VPSCTL_STATE`, `VPSCTL_APPS_ROOT`, `VPSCTL_BACKUP_ROOT` pointed at a temp dir (env restored after load), sets `DRY=True`, stubs `has_cert` and `nginx_http2_on`, redirects nginx dirs and the logformat file, and replaces `run` with a recorder returning `(0, "")`. No command from the host is executed.
- `test_golden.py` has `RenderGolden` (5 render cases + `test_render_pin`) and `DryLogGolden` (activate first/flip/rollback/same-release/static-only/adopt, prepare python/uv sync/static copy, CI deploy, `test_deterministic`): 17 tests.
- `unit.php` gained `agent: unittest (golden + agent)` and `dashboard: node --test`; the node check fails loudly if `node` is missing and passes with zero test files (`tests 0`, exit 0).

## Task Commits

1. **Task 1 (tracer): harness, one DRY golden, gate wiring** - `abad586` (test)
2. **Task 2: full golden set and render pin** - `acdd003` (test, subject starts with `test(01-01): chốt golden`)

## Measurements

- PHP gate pass count before editing `unit.php`: **114**; after: **116** (0 lỗi), i.e. +2 as required.
- `node --test vps/dashboard/tests/` at this commit: `tests 0`, exit 0 (01-02 tests not present yet).
- `git diff --quiet de860ea -- vps/agent/vpsctl` exits 0 (vpsctl untouched).
- Fixtures: 10 `dry-*.txt`, 5 `render-*.txt`, `render.sha256`; `grep -rlE '[0-9]{8}-[0-9]{6}|/tmp/' golden/` prints nothing; hostname absent.
- `http2 on;` count: 1 in `render-vhost-ssl-http2.txt`, 0 in `render-vhost-ssl-nohttp2.txt`; `runuser -u app-demo` appears 2 times in `dry-prepare-python.txt` (baseline wrapper that Plan 01-06 will change under review).

## Mutation check (required by Task 2)

- Appended one character to `golden/dry-activate-flip.txt`: suite failed with `FAIL: test_activate_flip` and the message `khác fixture golden/dry-activate-flip.txt` plus a unified diff; restored, suite green again (17 tests OK).
- Extra check: appended one character to `golden/render-unit-python.txt`: `test_render_pin` failed (`golden/render-unit-python.txt lệch render.sha256`) and `test_unit_python` failed; `sha256sum -c` reported FAILED; restored, green again.

## Deviations from Plan

### Auto-fixed Issues

None. Plan executed as written, with these implementation choices inside its discretion:

- `check_golden` raises `AssertionError` with a unified diff naming the fixture (module-level function, not a TestCase method).
- Under `UPDATE_RENDER_GOLDEN=1`, writing a render fixture also rewrites `render.sha256` and `test_render_pin` skips, so regeneration is a single deliberate step.
- Fixtures and the extended `test_golden.py` share commit `acdd003` rather than the fixtures being alone in a separate commit, so no commit leaves the suite red.

### Process note (not a plan deviation)

- The executor commit guard (`git.base-branch --is-protected`) reports `main` as protected, while the dispatch is sequential on `main` with `branching_strategy: none` (the execute-phase workflow's `protected-branch.md` explicitly continues on the current branch in that case). Commits were made on `main` as dispatched; `git.allow_default_branch_commits` was NOT set by the executor.

## Known Stubs

None.

## Threat Flags

None. Harness is local-only; T-01-01 (baseline integrity) mitigated by committing fixtures from untouched code with a sha256 pin; T-01-02 (harness running agent code) mitigated by `run` recorder, `DRY=True`, and all paths in a temp dir.

## Issues Encountered

None.

## Next Phase Readiness

Plans 01-02 onward can refactor vpsctl with the golden net green. Any change to DRY output requires `UPDATE_GOLDEN=1` plus a stated delta; render fixtures must stay identical.

## Self-Check: PASSED

- FOUND: vps/agent/tests/vpsctl_harness.py, vps/agent/tests/test_golden.py, vps/agent/tests/golden/render.sha256, 5 render-*.txt, 10 dry-*.txt, vps/dashboard/tests/unit.php (modified)
- FOUND commits: abad586, acdd003 (ancestors of HEAD)
