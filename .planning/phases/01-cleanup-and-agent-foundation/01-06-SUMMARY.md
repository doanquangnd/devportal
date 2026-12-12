---
phase: 01-cleanup-and-agent-foundation
plan: 06
subsystem: infra
tags: [vpsctl, systemd-run, cgroup, git-hardening, uv, python-unittest, golden-tests]

requires:
  - phase: 01-01
    provides: golden harness (dry-*.txt, render.sha256)
  - phase: 01-04
    provides: locks, RUN_PATH
  - phase: 01-05
    provides: ConfigTxn, config_lock
provides:
  - run_capped (systemd-run transient unit as the app user with MemoryMax, MemorySwapMax=0, CPUWeight, Nice, OOMScoreAdjust)
  - GIT hardened prefix and repo_git ownership precondition for every root git call
  - venv_version (pyvenv.cfg, no interpreter executed), py_freeze(py, user), PROTECTED_USERS
  - adopt.from fallback via an owner-built bundle; git_info running as the directory owner
  - class Capped / CappedGit with build-tool and git AST guards
affects: [01-07, 01-09, 01-13]

actuals:
  tokens: 12800
  tasks: 3
  commits: 5

plan_head_before: b7bd694c820fbce420964387faa4f461d24b69fa
plan_head_after: 40c745c

tech-stack:
  added: []
  patterns:
    - "Repo code runs only through run_capped (transient systemd unit, User=<app user>); as_user is a thin caller"
    - "Root git only as GIT + [-C, repo.git] after repo_git verified owner/symlink/permission bits; AST guards pin both rules"

key-files:
  created: []
  modified:
    - vps/agent/vpsctl
    - vps/agent/tests/test_agent.py
    - vps/agent/tests/golden/dry-prepare-python.txt
    - vps/agent/tests/golden/dry-prepare-uvsync.txt
    - vps/agent/tests/golden/dry-prepare-static-copy.txt
    - vps/agent/tests/golden/dry-ci-deploy.txt
    - vps/dashboard/tests/unit.php

key-decisions:
  - "The cap string is passed to systemd-run verbatim (-p MemoryMax=600M -p MemorySwapMax=0), validated by ^\\d{2,5}M$, never converted"
  - "No --quiet on systemd-run so the 'Finished with result: oom-kill' line lands in the job log"
  - "repo_git refuses (Fail naming the offending path) instead of chowning: the owner decides the fix if the live repo.git of mailchecker is root-owned-but-loose"
  - "adopt fallback lives in a new adopt_fetch(): owner builds the bundle under run_capped (256M), root fetches only that file, bundle dir removed in finally"
  - "git_info: same uid as the agent runs directly, any other owner via run_capped; protected users return {root, skipped} with no git call"

patterns-established:
  - "New root-side tools that touch repo content must use run_capped; new git list literals must start from GIT (two AST tests fail otherwise)"

requirements-completed: [CORE-04]

coverage:
  - id: D1
    description: "uv venv / pip install / sync run through run_capped as the app user with MemoryMax=600M and MemorySwapMax=0 verbatim in the DRY golden"
    requirement: "CORE-04"
    verification:
      - kind: unit
        ref: "vps/agent/tests/golden/dry-prepare-python.txt via test_golden.DryLogGolden.test_prepare_python"
        status: pass
    human_judgment: false
  - id: D2
    description: "py_freeze and version reads no longer execute app-controlled interpreters as root; build-tool AST guard has teeth"
    requirement: "CORE-04"
    verification:
      - kind: unit
        ref: "test_agent.Capped (py_freeze, venv_version, pydiff, build tool guard)"
        status: pass
    human_judgment: false
  - id: D3
    description: "Root git only inside an ownership-verified repo.git with hardened prefix; adopt fallback via owner bundle; app-scan git as owner; git AST guard"
    requirement: "CORE-04"
    verification:
      - kind: unit
        ref: "test_agent.CappedGit (repo_git refusals, adopt bundle, protected user, git_info, AST guard, golden prefix)"
        status: pass
    human_judgment: false
  - id: D4
    description: "A real cgroup OOM kill of a repo command (job log shows oom-kill, MySQL/nginx unaffected) on the live systemd"
    requirement: "CORE-04"
    verification: []
    human_judgment: true
    rationale: "Backstop truth in the plan: needs a root system manager; verified on the live VPS in the attended prepare of Plan 01-09 (A4/A9)"

duration: 12min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 06: Capped repo execution and git hardening Summary

**uv runs as the app user inside a `systemd-run` transient unit capped at `MemoryMax=600M MemorySwapMax=0`, and root git runs only in an ownership-verified `repo.git` with hooks and fsmonitor disabled (adopt fallback reads an owner-built bundle, app-scan runs git as the directory owner).**

## Performance

- **Duration:** about 12 min
- **Completed:** 2026-12-12
- **Tasks:** 3 (1 tracer, 2 auto/tdd)
- **Commits:** 5, measured from the ledger (base b7bd694): 3 feat, 2 test (RED)

## Accomplishments

- `run_capped(user, argv, env, cwd, mem, check, capture, timeout)` builds `systemd-run --wait --pipe --collect -p User=… -p MemoryMax=… -p MemorySwapMax=0 -p CPUWeight=20 -p Nice=10 -p OOMScoreAdjust=500 [-p WorkingDirectory=…] -- env -i … argv`. `as_user` delegates to it, so the four uv call sites in `job_app_prepare` are untouched.
- `py_freeze(py, user)` runs `uv pip freeze` through `run_capped` (capture, 256M, 60s); `venv_version(py)` reads `version_info` (uv) or `version` (stdlib) from `pyvenv.cfg`. `app-pydiff` and `app-scan` no longer run any venv interpreter as root.
- `GIT` prefix on every git list literal; `repo_git(repo)` checks the app root, `repo.git`, `config` and `hooks` (agent uid, not a symlink, no group/world write) before the five caller groups run git (fetch, resolve, log/archive, ci_scan, ci deploy merge-base).
- `adopt_fetch`: the old directory's owner creates the bundle under `run_capped`, the bundle is checked (regular file, owner), root fetches only that file into `repo.git`, temp dir removed in `finally`; `gitconfig-safe`, `GIT_CONFIG_GLOBAL` and `safe.directory=*` are gone; protected users are skipped.
- `git_info` resolves the owner first: same uid as the agent runs directly, other owners via `run_capped(capture=True)`, protected users return `{"root", "skipped"}` with no git call; the `-C top` repository must have the same owner.
- Tests: `Capped` (7) + `CappedGit` (14) = 21 test names containing "Capped"; build-tool and git AST guards each include a synthetic bad snippet proving they have teeth.

## Task Commits

1. **Task 1 (tracer): run_capped replaces runuser, goldens and unit.php** - `c9acb8b` (feat)
2. **Task 2 RED:** `1b7b9f0` (test)
3. **Task 2 GREEN: py_freeze as app user, venv_version** - `44406d7` (feat)
4. **Task 3 RED:** `6aba95d` (test)
5. **Task 3 GREEN: repo_git, GIT, adopt bundle, git_info** - `40c745c` (feat)

## TDD notes

- Task 2 RED (`1b7b9f0`): 2 failures + 4 errors on the target Capped tests (the AST guard reported `py_freeze` line 2702 running `uv pip freeze` as root; `py_freeze()` took 1 argument; `venv_version` missing; pydiff returned `''` for the Python version). All fail on the planned behaviour, not on discovery or syntax.
- Task 3 RED (`6aba95d`): 5 failures + 7 errors (`GIT`/`repo_git` missing, AST guard listing the raw git literals, golden lines without the prefix, `git_info` using `safe.directory=*` and ignoring ownership, adopt fallback failing on the legacy `gitconfig-safe` write).
- `gsd_run check tdd-red-evidence` was not run: the plan is `type: execute` (not `type: tdd`) and no `tdd_mode` gate was passed; semantic inspection of the RED output was done by hand as above.

## Verification

- `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s vps/agent/tests`: 130 tests OK.
- `php vps/dashboard/tests/unit.php`: 124 pass, 0 fail (the known `metrics 1h` flake did not occur).
- Golden delta vs the 01-01 baseline: only `runuser -u app-demo` to `systemd-run --wait --pipe` lines and `$ git` lines gaining the GIT prefix (gate prints nothing); `render.sha256` unchanged and `sha256sum -c` OK.
- Acceptance greps (Task 3): `repo_git` 1, `GIT =` 1, `"git", "-C"` 0, `safe.directory` (non-comment) 0, `GIT_CONFIG_GLOBAL` 0, `"bundle", "create"` 1, `no-optional-locks` 2.

## Deviations from Plan

### Auto-fixed Issues

None.

### Plan accounting discrepancy (not a code deviation)

**Acceptance criterion `grep -v '^[[:space:]]*#' vps/agent/vpsctl | grep -c '\["git"'` prints 2 cannot hold as written.** It prints 3: the `GIT` constant, the `git --version` probe in `versions()`, and the response key `res["git"] = gi` in `cmd_app_scan`, which the pattern also matches (the key must stay because the dashboard reads it, and the plan says response keys are unchanged). The intent (no other git argv list literal) is enforced and passing through `raw_git_lists`, the AST guard (`test_capped_git_ast_guard_clean_on_vpsctl`), which only inspects list literals.

**Total deviations:** 0 auto-fixed, 1 plan-accounting note. **Impact:** none on behaviour.

### Implementation choices inside plan discretion

- Test classes are `Capped` (build tools, py_freeze, venv) and `CappedGit` (git), so the plan's "10 test names containing Capped" gate counts both (21).
- The adopt logic is a separate function `adopt_fetch(repo, src, ok)` called from `git_fetch` (same trigger condition, same log line, same `check=not ok` semantics); in DRY it prints the `run_capped` and `fetch` lines without touching the filesystem.
- `run_capped` capture mode passes no `check` to `run` (callers inspect the returned code, as `py_freeze` and `git_info` do).

## Known Stubs

None.

## Threat Flags

None. All new surface is the local transient unit and a `/var/tmp/vpsctl-bundle-*` directory removed in `finally`; both are covered by T-01-17/18/19/48/20/21 in the plan's register.

## Issues Encountered

None.

## Next Phase Readiness

- Plan 01-07 can reuse `PROTECTED_USERS`.
- Plan 01-09 attended prepare must confirm on the live srv143: `systemd-run -p User=` from the job unit works and prints `Finished with result`, the real cgroup OOM kill (D4, backstop truth), and that mailchecker's `repo.git` passes `repo_git` (it was created by root and never chowned; if it is refused the message names the offending path and the owner decides the fix, there is no automatic chown).
- Plan 01-13 (CORE-06 RAM/disk preflight) is unaffected.

## Self-Check: PASSED

- FOUND: vps/agent/vpsctl (run_capped, GIT, repo_git, adopt_fetch, venv_version, py_freeze(py, user), PROTECTED_USERS), vps/agent/tests/test_agent.py (class Capped, CappedGit), four dry-*.txt goldens, vps/dashboard/tests/unit.php
- FOUND commits: c9acb8b, 1b7b9f0, 44406d7, 6aba95d, 40c745c (ancestors of HEAD)
