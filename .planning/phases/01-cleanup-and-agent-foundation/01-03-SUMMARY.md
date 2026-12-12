---
phase: 01-cleanup-and-agent-foundation
plan: 03
subsystem: agent
tags: [vpsctl, spec-schema, loader, agent-caps, python-unittest, ast-gate]

requires:
  - phase: 01-cleanup-and-agent-foundation
    provides: "01-01 golden harness (vpsctl_harness, golden fixtures) and the single PHP test gate; 01-02 dashboard agentInfo that reads schema/types"
provides:
  - "SPEC_SCHEMA = 2, spec_upgrade (pure, idempotent), load_spec (the only spec reader), spec_save (atomic + one-time .v1.bak), spec_names, agent_caps"
  - "vpsctl 0.9.0: version/status report schema, types, drivers; apps response carries broken"
  - "app_validate emits schema and runtime, refuses schema > SPEC_SCHEMA"
  - "Stricter AST gate in test_agent.py (also catches pathlib reads) forbidding raw spec reads outside load_spec/spec_save"
affects: [01-04, 01-05, 01-06, 01-07, 01-08, 01-09, 01-10, 01-11, 01-12, 01-13, phase-03, phase-04]

actuals:
  tokens: 7350
  tasks: 2
  commits: 3

plan_head_before: 6cfbcaa607cbb90826b8d66e7621a0aa28cd5fca
plan_head_after: f546222cd818cf126981b44819e0e5f8025f98e8

tech-stack:
  added: []
  patterns:
    - "One loader for every spec read: load_spec(name, strict) with strict for mutating paths and tolerant for read-only listings"
    - "Schema-gated save: refuse input and on-disk specs newer than SPEC_SCHEMA; runtime always recomputed, never trusted from input"
    - "Atomic spec write via tmp + os.replace in a 0700 dir, with a one-time <app>.json.v1.bak"

key-files:
  created:
    - vps/agent/tests/test_agent.py
  modified:
    - vps/agent/vpsctl

key-decisions:
  - "SPEC_SCHEMA = 2 carries only schema + runtime (RESEARCH A5); workers/schedule/hooks arrive additively in Phases 3-4"
  - "A newer-schema spec whose shape is still compatible is listed by apps (tolerant raw dict); only specs that break app_summary or JSON parse go under broken"
  - "all_specs drops raw newer specs that lack string name/domain, and monitor-install skips newer-schema specs instead of rendering a wrong vhost with the old renderer"
  - "app-get is tolerant (shows a newer spec for inspection) but app-save loads the on-disk spec strict, so an old agent cannot overwrite a newer one"

patterns-established:
  - "Any new reader of APPS_DIR spec files must go through load_spec; test_no_raw_spec_reads_outside_loader fails otherwise (pathlib, io.open, codecs.open included)"
  - "Plan 01-12 reuses spec_save and must pass the loaded spec as old to app_validate so ports stay unchanged (STATE.md override)"

requirements-completed: [CORE-02, CORE-07]

coverage:
  - id: D1
    description: "load_spec upgrades v1 specs to schema 2 in memory (runtime python/static), never rewrites the file; strict refuses newer, tolerant returns raw"
    requirement: "CORE-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#SpecLoader (upgrade, boundary, idempotent, no-write, CLI app-get)"
        status: pass
    human_judgment: false
  - id: D2
    description: "No function except load_spec/spec_save reads a spec file under APPS_DIR (AST gate, 6 raw reads at de860ea, 0 now)"
    requirement: "CORE-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#SpecLoader.test_no_raw_spec_reads_outside_loader and the plan's one-liner (prints 0 [])"
        status: pass
    human_judgment: false
  - id: D3
    description: "app-save is schema-aware: refuses input schema 3 and on-disk newer spec with a Vietnamese message naming install-remote.sh, keeps .v1.bak once, atomic write"
    requirement: "CORE-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#SpecLoader (save refusals, v1.bak once, round trip renders identical)"
        status: pass
    human_judgment: false
  - id: D4
    description: "Listings (apps, collect, backups, backup-all, monitor-install) survive newer or corrupt specs; apps reports broken"
    requirement: "CORE-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_agent.py#SpecLoader (apps listing tolerates bad specs, all_specs sorted, empty dir)"
        status: pass
    human_judgment: false
  - id: D5
    description: "vpsctl 0.9.0 reports version, schema 2, types and drivers [static, python] from version and status"
    requirement: "CORE-07"
    verification:
      - kind: command
        ref: "python3 vps/agent/vpsctl version | grep -q '\"schema\":2'; SpecLoader.test_cli_version_reports_caps"
        status: pass
    human_judgment: false
  - id: D6
    description: "A reader concurrent with app-save sees the whole old or whole new file"
    requirement: "CORE-02"
    verification:
      - kind: review
        ref: "spec_save: tmp file + os.replace (backstop truth, not unit-testable as a race)"
        status: pass
    human_judgment: true
    rationale: "Atomicity of os.replace is a POSIX guarantee; no test can exercise the race window deterministically."

duration: 5min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 03: Spec loader and agent capabilities Summary

**One `load_spec` serves every spec read in vpsctl (v1 upgraded in memory to schema 2, newer specs refused on save with a message naming install-remote.sh), and `version`/`status` report schema, types and drivers as vpsctl 0.9.0.**

## Performance

- **Duration:** about 5 min
- **Completed:** 2026-12-12
- **Tasks:** 2 (1 tracer, 1 auto/tdd)
- **Commits:** 3 measured from the ledger (base 6cfbcaa): tracer feat, TDD RED test, TDD GREEN feat

## Accomplishments

- `SPEC_SCHEMA = 2`, `spec_upgrade`, `load_spec`, `agent_caps` behind `app_spec`; a v1 spec read through `app-get` returns `schema: 2, runtime: python` while the file and its mtime stay untouched.
- `app_validate` accepts schema 1..2 and refuses 3 (`schema 3`), ignores an input `runtime` and always emits `schema` and `runtime`, so the dashboard app-get, edit, app-save round trip is stable.
- `spec_save` writes tmp + `os.replace` in a 0700 directory and copies a v1 file to `<app>.json.v1.bak` exactly once; `cmd_app_save` loads the on-disk spec strict (a newer one is refused, file unchanged).
- `cmd_apps` returns `broken: [names]` for corrupt or reshaped specs instead of failing; `all_specs`, the port scan and the domain scan are tolerant and keep file-name ordering.
- Golden fixtures unchanged since `test(01-01): chốt golden` (`git diff --quiet` exits 0).

## Task Commits

1. **Task 1 (tracer): SPEC_SCHEMA, load_spec behind app_spec, agent_caps, vpsctl 0.9.0** - `d173b6d` (feat). Tracer verified end-to-end before expansion (unittest, `version` grep, goldens).
2. **Task 2 RED: tests and AST gate** - `794bd58` (test); 11 of the new tests failed as intended, and the gate listed 5 raw reads (the 6th, `app_spec`, was converted in Task 1).
3. **Task 2 GREEN: route every read through the loader** - `f546222` (feat)

## Measurements

- AST gate (plan one-liner) at HEAD of Task 1: still non-zero; after Task 2 prints `0 []`, exit 0. Stricter in-test gate (pathlib, io.open, codecs.open, alias chains) also returns `[]`, and a self-test proves it flags each read style and ignores `.state.` files, write-mode opens, other dirs and the two allowed functions.
- Python suite: 17 tests before, 43 after (26 in `SpecLoader`); PHP gate `116 đạt, 0 lỗi`.
- `python3 vps/agent/vpsctl version` prints `{"version":"0.9.0","schema":2,"types":["static","python"],"drivers":["static","python"],"ok":true}`.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing critical functionality] monitor-install skips newer-schema specs**
- **Found during:** Task 2 (reviewing all_specs callers for tolerant loading)
- **Issue:** `job_monitor_install` rewrites vhosts for every spec from `all_specs()`. With tolerant loading a newer-schema spec would be rendered by the old renderer and could write a wrong vhost over a working site.
- **Fix:** skip specs with `schema > SPEC_SCHEMA` and say so (names install-remote.sh); the existing vhost stays untouched.
- **Files modified:** vps/agent/vpsctl
- **Commit:** f546222

**2. [Rule 2 - Missing critical functionality] all_specs drops raw specs without string name/domain**
- **Found during:** Task 2
- **Issue:** callers (collect ssl check, backups, backup-all) index `a["name"]`/`a["domain"]`; a reshaped newer spec would raise KeyError and break the whole job, which is exactly what T-01-07 forbids.
- **Fix:** tolerant listing only returns dicts whose `name` and `domain` are strings.
- **Files modified:** vps/agent/vpsctl
- **Commit:** f546222

**3. [Plan extension - STATE.md override] AST gate extended to pathlib**
- STATE.md warned the plan's one-liner misses pathlib reads. The in-test gate `raw_spec_reads` tracks names derived from `APPS_DIR` through assignments and loops and flags `Path(...)`, `.read_text()`, `.read_bytes()`, `.open()`, `io.open` and `codecs.open`, in addition to `read()` and read-mode `open()`. The plan's own one-liner was also run and passes.
- **Files modified:** vps/agent/tests/test_agent.py
- **Commit:** 794bd58

**Total deviations:** 2 auto-fixed (Rule 2), 1 planned extension. **Impact:** none on scope; both fixes harden the tolerant paths the plan introduced.

### Implementation notes (inside plan discretion)

- A newer-schema spec that still has the keys `app_summary` needs is listed by `apps` (shown, not hidden); only parse failures or reshaped specs go under `broken`. The plan's behavior line (valid app returned, corrupt one under `broken`) holds.
- `cmd_apps` catches `Fail, KeyError, TypeError, ValueError, AttributeError` around each app so one bad spec cannot fail the listing.
- `spec_names()` helper centralizes the sorted `*.json` glob (excluding `*.state.json`), which does not match `*.json.v1.bak` or `*.json.tmp`.
- TDD gate: the RED commit leaves the suite red by design (11 failures) until GREEN `f546222`.

## Auth Gates

None.

## Known Stubs

None.

## Threat Flags

None. Mitigations in the plan threat model are in place: T-01-06 (input and on-disk newer schema refused, runtime recomputed), T-01-07 (tolerant per-file loading, `broken` list), T-01-08 (tmp + os.replace in 0700 dir, one-time `.v1.bak`).

## Issues Encountered

None. Nothing was run against the live VPS and install-remote.sh was not run; the agent changes are local-only until a later deploy.

## Next Phase Readiness

- The agent now reports `schema`/`types`/`drivers`, which the dashboard `agentInfo` (01-02) already consumes; redeploying 0.9.0 to srv143 (install-remote.sh) is a separate, explicitly allowed step.
- 01-12 must reuse `spec_save` and pass the loaded spec as `old` to `app_validate` so ports stay unchanged (STATE.md plan-checker override).
- Version 0.9.0 means an old-agent save (0.8.2) still strips `schema`/`runtime`; harmless because the loader re-derives them and the dashboard warns about old agents.

## Self-Check: PASSED

- FOUND: vps/agent/tests/test_agent.py, vps/agent/vpsctl (SPEC_SCHEMA, load_spec, spec_save, agent_caps, VERSION 0.9.0)
- FOUND commits: d173b6d, 794bd58, f546222 (ancestors of HEAD)
- Re-run: unittest 43 OK, PHP gate 116 đạt / 0 lỗi, AST one-liner `0 []`, goldens unchanged
