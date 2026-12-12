---
phase: 01-cleanup-and-agent-foundation
plan: 08
subsystem: dashboard
tags: [javascript, php, node-test, leftovers, trash, ask-dialog, clean-01, clean-02]

requires:
  - phase: 01-02
    provides: "capture-at-click server pattern (const srv = ctx.cur() before await), followJob with srv, vps:job-done event"
  - phase: 01-07
    provides: "agent commands leftovers and trash-list (type, id, rule, app, path, points_to, size, owner, refs, blocks, warn, fits_trash)"
  - phase: 01-12
    provides: "job kinds leftover-trash, leftover-delete (typed name), trash-restore, trash-purge (typed name)"
provides:
  - "GET ?part=leftovers (150 s timeout) and ?part=trash; section #c-left in the Kiểm kê (security) pane"
  - "leftovers.js pure helpers: LEFTOVER_LABEL, impactList, askTrash, askDelete, askRestore, askPurge, typedFor, canTrash, canDelete, deleteParams, purgeParams, oldAgent"
  - "Còn sót and Thùng rác sections in manage.js with confirm dialogs, typed Xoá ngay and reload after jobs"
  - "procEnv forwards VPSCTL_UNIT_DIR and VPSCTL_LEFTOVER_ROOTS to CLI tests"
affects: [01-09, 01-10, 01-11]

actuals:
  tokens: 8335
  tasks: 2
  commits: 3

plan_head_before: a2ef6e534301721418b652dc102e13e1e50c3263
plan_head_after: 4c9fcf26d64856f8f8ff561c12f8f12487f9e824

tech-stack:
  added: []
  patterns:
    - "Capture srv before the first await, ignore the response (and the job reload) unless srv is still the current server; a sequence counter also drops older overlapping loads"
    - "Dashboard sends only (type, id) or a trash id plus the typed name; the agent derives paths and re-checks name and no-room condition"
    - "Job bodies are built as { kind, params } literals and spread into post('job', { id: srv, ...job })"

key-files:
  created:
    - vps/dashboard/assets/js/leftovers.js
    - vps/dashboard/tests/leftovers.test.mjs
  modified:
    - vps/dashboard/index.php
    - vps/dashboard/lib/transport.php
    - vps/dashboard/assets/js/manage.js
    - vps/dashboard/tests/unit.php

key-decisions:
  - "canTrash treats fits_trash null (size not measurable) as allowed to try, while canDelete requires fits_trash === false exactly, so an unmeasured item is never offered a permanent delete"
  - "canDelete and deleteParams/purgeParams also require the typed name to match ^[A-Za-z0-9@._-]{1,64}$ (the RE_ARG filter), so no request that index.php would reject is built; such a row simply offers no button"
  - "Leftovers and trash are fetched in parallel (Promise.all) and drawn together; the result is dropped when the selected server changed or a newer load started"
  - "A row with fits_trash === false that is not blocked always shows the note 'Thùng rác không đủ chỗ', even when canDelete is false because of the name filter"
  - "Any finished job started from this section (success or failure) reloads both lists, so a trash that filled up meanwhile turns the row into a Xoá ngay row"

patterns-established:
  - "Hidden section data kept in module state (left = { srv, r, t }); click handlers look the item up by type+id or trash id instead of trusting DOM text"

requirements-completed: [CLEAN-01, CLEAN-02]

coverage:
  - id: D1
    description: "Kiểm kê lists leftovers (type, path, size, owner, app, refs, warnings, Trỏ tới); items with blocks show the reasons and no button; Chuyển vào thùng rác goes through ask() with an impact list and starts leftover-trash on the server captured at the click"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/dashboard/tests/leftovers.test.mjs#impactList, askTrash, canTrash"
        status: pass
      - kind: unit
        ref: "vps/dashboard/tests/unit.php: block 'Dọn đồ còn sót' (leftovers lists orphan backup, leftover-trash moves it, list no longer shows it)"
        status: pass
    human_judgment: true
    rationale: "Rendering, dialog look and the real click flow need a real browser; a throwaway fake-DOM smoke run (not committed) confirmed escaping, button choice per row, server-switch drop and the old-agent hint"
  - id: D2
    description: "Thùng rác section with Khôi phục (ask with impact) and Xoá ngay (typed); trash-list, restore and purge work against the agent through fake-ssh"
    requirement: "CLEAN-02"
    verification:
      - kind: unit
        ref: "vps/dashboard/tests/leftovers.test.mjs#askRestore, askPurge, purgeParams"
        status: pass
      - kind: unit
        ref: "vps/dashboard/tests/unit.php: trash-list, trash-restore, trash-purge wrong name refused and right name removes"
        status: pass
    human_judgment: true
    rationale: "Same as D1: DOM and dialog behavior is not exercised by node tests"
  - id: D3
    description: "D-02 prohibition: a permanent delete is never started without typing the item's name, and Xoá ngay is not offered on a leftover that fits in the trash"
    requirement: "CLEAN-02"
    verification:
      - kind: unit
        ref: "vps/dashboard/tests/leftovers.test.mjs#canDelete (3 tests), askDelete, askPurge, deleteParams"
        status: pass
      - kind: unit
        ref: "vps/dashboard/tests/unit.php: leftover-delete refused while the trash has room, trash-purge refused with a wrong name"
        status: pass
    human_judgment: false
  - id: D4
    description: "Old agent (leftovers or job kind unknown) shows an update hint with install-remote.sh instead of a raw error"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/dashboard/tests/leftovers.test.mjs#oldAgent"
        status: pass
    human_judgment: false
  - id: D5
    description: "Behavior on the real VPS (real unit, vhost and old mailchecker directory, real sizes and timings of the leftovers scan)"
    requirement: "CLEAN-01"
    verification: []
    human_judgment: true
    rationale: "Local-only plan by instruction (no ssh, no install-remote.sh); verified in the attended deploy with the owner's confirmation (D-07)"

duration: about 25 min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 08: Còn sót and Thùng rác in Kiểm kê Summary

**The Kiểm kê page now lists leftovers and the 7-day trash; every cleanup, restore and permanent delete runs through an ask() dialog that lists exactly what changes and a vpsctl job on the server captured at the click, with the item's typed name required (and re-checked by the agent) for any permanent delete.**

## Performance

- **Tasks:** 2 (1 tracer, 1 auto/tdd)
- **Commits:** 3, measured from the ledger (base a2ef6e5): 1 feat (tracer), 1 test (RED), 1 feat (GREEN)
- **Files:** 2 created, 4 modified (all under `vps/dashboard`)
- **Duration:** about 25 min

## Accomplishments

- **Tracer (Task 1):** `GET ?part=leftovers` (150 s because `du` of the old ~900 MB directory can be slow), the `#c-left` card, `leftovers.js` with the first helpers, `loadLeftovers()` using capture-then-recheck, one row per leftover with every agent string through `esc()`, blocked rows showing `tag('bad', 'đang dùng')` plus the escaped reasons and no button, and the `leftover-trash` flow (`ask(askTrash(...))` then `post('job', { id: srv, kind: 'leftover-trash', params: [type, id] })`). `transport.php` forwards `VPSCTL_UNIT_DIR` and `VPSCTL_LEFTOVER_ROOTS` so the CLI tests can drive the agent against a temp tree.
- **Trash and typed delete (Task 2):** `GET ?part=trash`; the Thùng rác section (original path, size, time ago, days left, total and free space) with `Khôi phục` (ask, no typing) and `Xoá ngay` (typed). On leftover rows `Xoá ngay` replaces the trash button only when `canDelete(item)` (not blocked, `fits_trash === false`, name passes the RE_ARG filter), with the note `Thùng rác không đủ chỗ`. Permanent deletes send the typed name as the last job param (`leftover-delete <type> <id> <name>`, `trash-purge <tid> <name>`).
- **Old agent:** when `leftovers`/`trash-list` answer `lệnh không hợp lệ` (or a job answers `job không hợp lệ…`) the card shows a hint to update vpsctl with `install-remote.sh` instead of the raw error.
- **Reload:** jobs started here are remembered; on `vps:job-done` (only emitted for the current server) both lists reload, success or failure.
- **PHP checks through fake-ssh:** new `▶ Dọn đồ còn sót` block (12 checks): procEnv forwarding, orphan backup listed and none for the app that still has a spec, `leftover-trash` moves it, `trash-list` shape (7-day expiry, free space), restore puts it back, `leftover-delete` refused with `còn đủ chỗ`, `trash-purge` refused with a wrong name and succeeding with the right one, `../x` refused at RE_ARG and by vpsctl.

## Task Commits

1. **Task 1 (tracer): Còn sót list, ask with impact, leftover-trash job** - `8c3ffd7` (feat)
2. **Task 2 RED** - `7a34bae` (test); **GREEN: Thùng rác, restore, typed Xoá ngay** - `4c9fcf2` (feat)

## Measurements

- `node --test vps/dashboard/tests/`: 39 tests, 39 pass (chain 6, agent 7, deploy-lock, leftovers 13, others).
- `php vps/dashboard/tests/unit.php`: 136 pass, 0 fail (128 after the tracer; the metrics flake did not occur).
- Mutation check: removing the `fits_trash === false` condition from `canDelete` turned `leftovers.test.mjs` red (1 failing), then restored.

## TDD Gate Compliance

- **RED (Task 2)**, evidence `.gsd/tdd-evidence/01-08/task2-red.json` (git-ignored): `gsd_run check tdd-red-evidence` returned `RED_EVIDENCE_OK` (`target_test_failed`, 13 tests, 9 failing, 4 passing). Semantic assessment: the target test `askDelete: phải gõ tên, …` failed on `assert.equal(typeof askDelete, 'function')` because `leftovers.js` did not export it yet (feature absent, not a load or syntax fault). The 4 passing tests cover the Task 1 helpers (`canTrash`, `askTrash`, `impactList`, `oldAgent`) that already existed from the tracer.
- **GREEN** `4c9fcf2` follows RED `7a34bae`. No REFACTOR commit was needed.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Job id in the unit.php `_run` calls must be hex**
- **Found during:** Task 1 (first unit.php run)
- **Issue:** a job id such as `20261212-090000-lf01` fails `RE_JOB_ID` (`[0-9a-f]{4}`), so `_run` answered "tham số _run không hợp lệ".
- **Fix:** ids `…-1f01` to `…-1f06`.
- **Files modified:** `vps/dashboard/tests/unit.php`
- **Commit:** `8c3ffd7` (ids for later calls in `4c9fcf2`)

**2. [Rule 2 - Missing critical] Typed name must also pass the RE_ARG filter**
- **Found during:** Task 2 design review against index.php `case 'job'`
- **Issue:** a path segment with a space or accents would be sent as a job param and rejected by `index.php` only after the user typed the confirmation.
- **Fix:** `canDelete` requires `typedFor(item)` to match `^[A-Za-z0-9@._-]{1,64}$`; `deleteParams` and `purgeParams` return `null` otherwise (as the plan's behavior list already states for the params); the handlers show the stale-list toast and send nothing.
- **Files modified:** `vps/dashboard/assets/js/leftovers.js`, `vps/dashboard/assets/js/manage.js`
- **Commit:** `4c9fcf2`

### Narrowings and notes (no scope change)

- `facts()` is an internal helper shared by `impactList` (adds the 7-day line) and `askDelete` (adds the no-room and irreversible lines); `Trỏ tới` is omitted when `points_to` is only the item's own path (directories and backups), so it is not repeated.
- `leftJob(srv, { kind, params })` is the one place that posts the job and remembers it; the kind literals stay in each caller, which keeps the key-link pattern `kind: 'trash-restore'` greppable.
- Environment note, not a defect of this plan: `vpsctl leftovers` in the CLI tests also lists the developer machine's real `/etc/nginx/conf.d/*.conf` as `vhost-orphan` items because the nginx directory has no test override; the new checks only look at `backup` items and `trash-list`, so they do not depend on it.

**Total deviations:** 2 auto-fixed (1 blocking, 1 missing-critical), 3 narrowings. **Impact:** all within the plan's files; no scope change.

## Authentication Gates

None.

## Issues Encountered

None.

## Known Stubs

None.

## Threat Flags

None beyond the plan's threat model. T-01-31 (every agent string through `esc()`, ids in data attributes escaped; a throwaway fake-DOM run with `<img onerror>` and `<script>` payloads in path, owner, refs, warn and trash path produced no raw tags), T-01-32 (`srv` captured before `await ask()` and used for the post and `followJob`; a server switch during the load drops the result), T-01-33 (typed name, `fits_trash === false` rule, name re-checked by the agent, covered by node and unit.php checks), T-01-34 (RE_ARG filter plus vpsctl checks, covered by unit.php). The two new GET routes only call read-only agent commands behind the existing `needServer`.

## Next Phase Readiness

- Nothing was run against the live VPS. The attended deploy (D-07) still needs to confirm the real leftovers scan time, trashing `mail-checker-api.service`, the old mailchecker directory and the old vhost, and a restore, on the owner's chat confirmation.
- A dashboard against an agent older than Plan 01-07 shows the update hint in Còn sót; the global old-agent banner from Plan 01-02 already tells the owner to run `install-remote.sh`.
- Known gap left alone (out of scope): `backup.js` and `monitor.js` still read the selected server after an await (logged in `deferred-items.md` by Plan 01-02).

## Self-Check: PASSED

- FOUND: vps/dashboard/assets/js/leftovers.js, vps/dashboard/tests/leftovers.test.mjs
- FOUND commits: 8c3ffd7, 7a34bae, 4c9fcf2 (ancestors of HEAD)
- Acceptance greps re-run: `case 'leftovers'` 1, `VPSCTL_LEFTOVER_ROOTS` 1, `get('leftovers'` 1, `from './leftovers.js'` 1, `id="c-left"` 1, `case 'trash'` 1, `export function askDelete` 1, `export function canDelete` 1, `deleteParams(` 1, `purgeParams(` 1, `còn đủ chỗ` 1, `kind: 'trash-restore'` 1, `kind: 'leftover-delete'` 1, test file exists
- Plan verification: `node --test vps/dashboard/tests/` green (39), `php vps/dashboard/tests/unit.php` green (136 pass, 0 fail)
