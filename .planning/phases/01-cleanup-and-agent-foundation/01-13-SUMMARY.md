---
phase: 01-cleanup-and-agent-foundation
plan: 13
subsystem: infra
tags: [vpsctl, preflight, memory, disk, blue-green, python-unittest, golden]

requires:
  - phase: 01-04
    provides: locks and deploy marker (cmd__run, try_lock)
  - phase: 01-05
    provides: ConfigTxn (activation order that the preflight must precede)
  - phase: 01-06
    provides: run_capped / CAP_MEM_DEFAULT and the reviewed golden delta
provides:
  - "PF_MARGIN, PF_FLOOR, PF_FALLBACK, PF_FACTOR, PF_DISK_MIN defined once in vpsctl"
  - "_mem_bytes, preflight_check (pure), preflight_activate, preflight_prepare, _pf_report"
  - "Activation refuses before any side effect when MemAvailable is short of the extra instance plus 150 MiB, or disk is short of max(500 MiB, 2 x release)"
  - "Prepare refuses before fetching when disk is short"
  - "Test overrides VPSCTL_PF_MEMAVAIL / VPSCTL_PF_DISKFREE and class Preflight in test_agent.py"
affects: [01-09]

actuals:
  tokens: 4283
  tasks: 2
  commits: 3

plan_head_before: d170ef7017c89c511ed0736252d55519f1e4bf4b
plan_head_after: cd2de0448df1b8c2c99f3441dc4abf8ecf76c538

tech-stack:
  added: []
  patterns:
    - "Pure decision function (preflight_check) separate from the I/O wrapper (_pf_report) so boundaries are tested without stubs"
    - "DRY without overrides prints a fixed skip line, so goldens stay machine independent; the overrides make the real path testable through the CLI"
    - "Non-DRY pass line prints the computed numbers, which is what Plan 01-09 reads to calibrate PF_*"

key-files:
  created: []
  modified:
    - vps/agent/vpsctl
    - vps/agent/tests/test_agent.py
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

key-decisions:
  - "Memory formula is the owner amendment of 2026-12-12: need = min(MemoryMax, max(1.25 x current, 150 MiB)) + 150 MiB, not 2 x MemoryMax + 150 MB"
  - "A MemoryCurrent of UINT64_MAX (cgroup without a limit) is treated as no reading, so the estimate falls back to MemoryMax or 300 MiB"
  - "Only a same-release restart adds the old instance's current usage to MemAvailable; a different target release never does"
  - "When APPS_ROOT does not exist yet, free disk is measured on its nearest existing parent instead of crashing"
  - "preflight_prepare reuses the activation disk message ('Không kích hoạt; bản cũ vẫn phục vụ.') as the plan specifies"

patterns-established:
  - "Preflight runs right after the '▶ Kích hoạt' header and before site_probe in job_app_activate, and after the releases-dir check in job_app_prepare"

requirements-completed: [CORE-06]

coverage:
  - id: D1
    description: "A low-memory activation is refused end to end through the real CLI _run path, nothing written or started, old release keeps serving"
    requirement: "CORE-06"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#Preflight.test_preflight_cli_refuses_low_memory_activation_and_touches_nothing"
        status: pass
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#Preflight.test_preflight_refusal_in_job_changes_nothing"
        status: pass
    human_judgment: false
  - id: D2
    description: "Owner-approved estimate (current usage x 1.25, floor 150 MiB, cap MemoryMax, fallback 300 MiB, same-release adds old usage, static-only skips RAM)"
    requirement: "CORE-06"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#Preflight (estimate, fallback, same_release, static_only cases)"
        status: pass
    human_judgment: false
  - id: D3
    description: "Boundary and encoding: 400M parsed as 400 x 1024^2, available floored and needed ceiled in MB, equality passes, one byte below refuses"
    requirement: "CORE-06"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#Preflight.test_preflight_check_* and test_preflight_mem_bytes_parses_mib"
        status: pass
    human_judgment: false
  - id: D4
    description: "Prepare disk preflight and golden delta limited to one skip line per DRY activate and prepare; render goldens unchanged"
    requirement: "CORE-06"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#Preflight.test_preflight_prepare_* ; test_golden.py DryLogGolden ; render.sha256"
        status: pass
    human_judgment: false
  - id: D5
    description: "PF_* values are first guesses; whether they fit the real 2 GB VPS is unknown until the attended deploy of Plan 01-09"
    requirement: "CORE-06"
    human_judgment: true
    rationale: "RESEARCH A1: live MemAvailable and mailchecker RSS are not known from the repo; calibration needs the numbers the non-DRY pass line prints on the real host"

duration: 10 min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 13: RAM/disk preflight Summary

**Activation and prepare refuse up front with a Vietnamese message when MemAvailable or free disk is too low, using the owner-approved "extra instance" memory formula, and the old release keeps serving.**

## Performance

- **Duration:** about 10 min
- **Started:** 2026-12-12T14:24:50Z
- **Completed:** 2026-12-12T14:34Z
- **Tasks:** 2 (tracer + TDD)
- **Files modified:** 12

## Accomplishments

- `preflight_activate` runs right after the `▶ Kích hoạt` header and before `site_probe`, so a refusal happens before any unit start, vhost write, reload or site probe. Python apps only get the memory check; static-only apps check disk only.
- `preflight_prepare` checks disk before `▶ 1. Lấy mã nguồn`: free disk must be at least `max(500 MiB, 2 x active release size)`, or 500 MiB when no release exists yet.
- `preflight_check` is pure and holds all boundary and rounding rules: memory is checked first, MB means MiB, available is floored and needed is ceiled, equality passes.
- Constants `PF_*` live in one block with a Vietnamese comment pointing at the CONTEXT amendment and Plan 01-09; the non-DRY pass line prints the computed numbers for calibration.
- `class Preflight` has 14 tests: pure boundaries, rounding, estimates, fallback, same-release restart, static-only, disk need, refusal in the job changing nothing, prepare boundaries, DRY skip line, and a real CLI `_run` refusal.

## Task Commits

1. **Task 1 (tracer): preflight_check + preflight_activate wired into activate** - `5fae09f` (feat)
2. **Task 2 RED: tests for prepare, estimates, changes-nothing** - `defd089` (test)
3. **Task 2 GREEN: preflight_prepare and prepare goldens** - `cd2de04` (feat)

**Plan metadata:** committed separately after this file.

## Tracer gate

Auto mode was not active; `HUMAN_VERIFY_MODE` default `end-of-phase` and the tracer `<verify>` is automated only, so it was re-run end to end (full unittest suite, 241 tests, OK) and expansion continued. `⚡ Tracer verified end-to-end — expanding`.

## Verification

- `python3 -m unittest discover -s vps/agent/tests`: 250 tests, OK (14 Preflight tests).
- `php vps/dashboard/tests/unit.php`: 124 passed, 0 failed (the known `metrics 1h` flake did not occur).
- Golden delta gate (diff against the `test(01-01): chốt golden` baseline with Plan 01-06's four reviewed patterns plus `kiểm tra RAM/đĩa` filtered out) prints nothing.
- `sha256sum -c render.sha256`: all render goldens OK.
- Acceptance greps: `def preflight_check` 1, `preflight_activate(` in `job_app_activate` 1, `preflight_prepare(` in `job_app_prepare` 1, `bản cũ vẫn phục vụ` in test_agent.py 3, skip line present in `dry-activate-flip.txt` and `dry-prepare-python.txt`.

## Deviations from Plan

None - plan executed exactly as written.

Notes on small judgment calls (not deviations): UINT64_MAX `MemoryCurrent` handling and the parent-directory fallback for a missing `APPS_ROOT` were added as part of the "no reading" and "first deploy" empty-case truths. The memory-estimate cases test `preflight_activate` directly with stubbed `unit_mem`, `meminfo`, `du` and `shutil.disk_usage`, as the plan's behavior block asks.

## Issues Encountered

During test writing two of my own assertions were wrong (an `assertNotIn("RAM")` that matched the line prefix `kiểm tra RAM/đĩa`, and the rounding example had available and needed swapped). Both were test bugs, fixed before the GREEN commit.

## Known Stubs

None.

## Threat Flags

None. The `VPSCTL_PF_*` overrides are the accepted T-01-49 surface and are stripped by sudo `env_reset` in production.

## Next Phase Readiness

Plan 01-09's attended deploy should read the non-DRY line `▸ kiểm tra RAM/đĩa: RAM trống ~X MB (cần ~Y MB), đĩa trống ~A MB (cần ~B MB): đủ` on the real VPS. If a deploy that should fit is refused, the fix is a gap-closure plan tuning `PF_*` (RESEARCH A1). Nothing was run against the live VPS in this plan.

## Self-Check: PASSED

- `vps/agent/vpsctl`, `vps/agent/tests/test_agent.py` and the ten golden files exist and are modified as listed.
- Commits `5fae09f`, `defd089`, `cd2de04` are ancestors of HEAD.
