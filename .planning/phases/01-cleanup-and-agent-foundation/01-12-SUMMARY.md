---
phase: 01-cleanup-and-agent-foundation
plan: 12
subsystem: infra
tags: [vpsctl, leftovers, trash, nginx, systemd, config-txn, locks, python-unittest]

requires:
  - phase: 01-03
    provides: load_spec / app_validate / spec_save (the only readers and writers of spec files)
  - phase: 01-05
    provides: ConfigTxn / config_lock / nginx_test (CORE-03 transaction for vhost files)
  - phase: 01-07
    provides: leftover_detect / leftover_guard / leftover_blocks / trash_put / job leftover-trash
provides:
  - "leftover-trash for unit, vhost, dir and backup, under heavy plus the owning app's lock"
  - "leftover-delete (D-02 permanent delete, only when the trash has no room, typed name re-checked by the agent)"
  - "trash-restore (owner/mode preserved, member check, guard, spec field re-set, units only daemon-reload)"
  - "trash-purge (typed name) and trash_purge_expired (7-day expiry, .part and .stage cleanup) hooked into collect and backup-all"
  - "leftover_owner, trash_owner, trash_manifest, vhost_move, trash_restore_entry, _adopt_spec, HELD_LOCKS, RE_ADOPT_FROM, RE_ADOPT_VHOST"
affects: [01-13]

actuals:
  tokens: 15353
  tasks: 3
  commits: 5

plan_head_before: 2855fc29fea583986d4cc22fc3786a2692635701
plan_head_after: 15d80079356631230063f271439617ff3015ee95

tech-stack:
  added: []
  patterns:
    - "Every spec edit by the agent passes the loaded spec as `old` to app_validate so ports are never reallocated"
    - "vhost files only move through vhost_move = ConfigTxn(nginx_test, nginx) under config_lock; the site probe and any auto-restore run after it returns, so config_lock is never nested"
    - "The job re-resolves the owner and compares it with HELD_LOCKS (the locks cmd__run actually took)"

key-files:
  created: []
  modified:
    - vps/agent/vpsctl
    - vps/agent/tests/test_leftovers.py

key-decisions:
  - "Owner-accepted blocker fixed: _adopt_spec(name, key, value) loads the spec, sets adopt.<key>, and calls app_validate(d, old=<loaded spec>); clear and restore both go through it"
  - "The cleared spec is validated BEFORE anything is archived or removed, so an invalid spec refuses the job up front instead of failing after the source is gone"
  - "manifest records spec_value (the original adopt value) so restore puts back exactly what was there (adopt.from keeps its original spelling)"
  - "The tests relax RE_ADOPT_FROM / RE_ADOPT_VHOST (new module constants, same patterns as before) to accept the temp tree; app_validate itself still runs for real"
  - "A vhost trash that fails in nginx discards its new archive only when the file is back in place; otherwise the archive is kept for manual restore"

patterns-established:
  - "Job functions read HELD_LOCKS (set by cmd__run, None outside it) to check the lock they hold"
  - "Stage directories under TRASH_DIR/.stage/<id> (0700) carry vhost files through the nginx transaction"

requirements-completed: [CLEAN-01, CLEAN-02]

coverage:
  - id: D1
    description: "Old unit and old directory go to the trash end to end under the owner's lock; the spec field is cleared last; a site that gets worse triggers an automatic restore"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Removal (unit and dir end-to-end, probe auto-restore, owner lock, idempotency)"
        status: pass
    human_judgment: false
  - id: D2
    description: "Ports, rendered vhost and rendered unit identical before and after clear and restore of adopt.* (owner-accepted blocker)"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Removal.test_ports_vhost_and_unit_are_identical_after_clear_and_after_restore_for_unit / _for_dir / test_adopt_spec_helper_passes_old_even_with_other_apps_present"
        status: pass
    human_judgment: false
  - id: D3
    description: "CORE-03: vhost removal, permanent delete and restore only through ConfigTxn under config_lock; rollback and re-test on failure; no restart"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Vhost (9 tests)"
        status: pass
    human_judgment: false
  - id: D4
    description: "D-02 permanent delete only when the trash has no room and the typed name matches; trash-purge needs the matching name; restore refuses escaping archives and paths that exist again"
    requirement: "CLEAN-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Removal (delete and restore cases) and #Trash (purge cases)"
        status: pass
    human_judgment: false
  - id: D5
    description: "Entries older than 7 days, stale .part files and stale stage dirs are purged from collect (at most hourly) and backup-all without ever failing them"
    requirement: "CLEAN-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Trash (expired purge, collect hourly gate, collect and backup-all survive purge errors)"
        status: pass
    human_judgment: false
  - id: D6
    description: "Behavior on the real VPS: trashing mail-checker-api.service, the old mailchecker directory and old vhost, restore, and the site probe"
    requirement: "CLEAN-01"
    verification: []
    human_judgment: true
    rationale: "Local-only plan by instruction (no ssh, no install-remote.sh). Real systemd, nginx and dpkg behavior is verified in the attended deploy with the owner's chat confirmation (D-07)."

duration: 11min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 12: Remove leftovers, restore and purge Summary

**`leftover-trash` now removes units, old directories and vhosts through a verified 7-day trash under the owning app's lock with before/after site probes and automatic restore, nginx files only through ConfigTxn, D-02 permanent delete and typed purge, restore from the trash, and automatic 7-day expiry. Clearing or restoring `adopt.*` no longer moves an app's ports.**

## Performance

- **Duration:** about 11 min
- **Completed:** 2026-12-12
- **Tasks:** 3 (1 tracer, 2 auto/tdd)
- **Commits:** 5, measured from the ledger (base 2855fc2): 3 feat, 2 test (RED)
- **Files:** 2 (`vps/agent/vpsctl`, `vps/agent/tests/test_leftovers.py`)

## Accomplishments

- **Owner-accepted blocker (ports):** `app_validate(d, old=None)` reallocates `ports` because it scans every spec including the one being replaced. `_adopt_spec` passes the loaded spec as `old` on every clear and every restore (the only two `app_validate`/`spec_save` paths this plan adds). Tests prove the hazard (`test_without_old_app_validate_would_move_the_ports`: without `old`, mailchecker-like `[8100, 8101]` becomes `[8102, 8103]`) and then assert, for unit-adopted and adopt-dir items, that `ports`, `render_vhost` output, `render_unit` output and the whole spec (except the cleared field) are identical after clear and again after restore. A mutation check (dropping `old`) turned three of these tests red. The STATE.md override line is marked resolved.
- **Tracer (Task 1):** `leftover_owner`, `lock_names` for `leftover-trash` / `leftover-delete` (`["heavy", "app-<owner>"]` or `["heavy"]`) and `trash-restore`, `HELD_LOCKS` check ("app sở hữu đã đổi trong lúc chạy: thử lại"), before/after probe of every managed site, `daemon-reload` and `reset-failed` for units, spec field cleared last, automatic restore on a 2xx/3xx to worse change ("đã khôi phục lại"), `trash_restore_entry` with archive member check (no absolute, no `..`, nothing outside `<basename>`), guard on the original path (parent owner when the path is missing) and refusal when the path exists again.
- **Vhost, D-02 delete, restore job (Task 2):** `vhost_move` (ConfigTxn + config_lock), stage dirs 0700, `trash_put(remove=False)` for vhosts, `leftover-delete` (name equals last path segment, `trash_free() >= du + 200 MiB` refuses with "Thùng rác còn đủ chỗ"), `trash-restore` job. Failing nginx moves the file back, re-tests (two nginx calls), discards the new archive, and fails; restore failure keeps the entry and removes the stage.
- **Purge and expiry (Task 3):** `trash-purge <tid> <name>`, `trash_purge_expired(now)` (expired entries, `.part` and `.stage` older than 1 day, ignores names that are not trash ids), called from `cmd_collect` at most hourly (`trash_purged` in MON_STATE) and from `job_backup_all` before raising for failed backups, both inside try/except.
- **Tests:** classes `Removal` (30), `Vhost` (9), `Trash` (11) added; 236 agent tests total, all green with `-W error::ResourceWarning`; `php vps/dashboard/tests/unit.php` 124 pass, 0 fail; golden fixtures unchanged.

## Task Commits

1. **Task 1 (tracer): unit and directory removal, ports preserved** - `c6d1fbc` (feat)
2. **Task 2 RED** - `44b26e6` (test); **GREEN: vhost transaction, delete, restore** - `e9b16e9` (feat)
3. **Task 3 RED** - `accdef2` (test); **GREEN: purge and expiry** - `15d8007` (feat)

## TDD Gate Compliance

- **RED (Task 2)**, evidence `.gsd/tdd-evidence/01-12/task2-red.json` (ignored, removed with the tree): `gsd_run check tdd-red-evidence` returned `RED_EVIDENCE_OK` (`target_test_failed`, 25 of 39 tests failing). Semantic assessment: target `test_vhost_trash_rolls_back_when_nginx_fails_after_the_file_is_gone` failed on `64 != 1` because `leftover-trash` rejected type `vhost` (feature absent); the 14 passing tests are the earlier Removal tests.
- **RED (Task 3)**: `RED_EVIDENCE_OK`; target `test_purge_with_the_matching_name_deletes_archive_and_manifest` failed on its exit-code assertion because job kind `trash-purge` did not exist; 9 `Trash` tests failing, 2 passing trivially (collect survives purge errors and config lock free, both properties that hold before the hooks exist).
- **GREEN** commits `e9b16e9` and `15d8007` follow their RED commits. No REFACTOR commit was needed.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Test seam for app_validate's adopt regexes**
- **Found during:** Task 1 (clearing `adopt.from` / `adopt.vhost` re-validates the whole spec)
- **Issue:** `app_validate` accepts `adopt.from` only under `/home|/srv|/var/www|/opt` and `adopt.vhost` only under `/etc/nginx/...`; the test tree lives in a temp dir, so the real validation could not run on it.
- **Fix:** the two literal patterns became module constants `RE_ADOPT_FROM` and `RE_ADOPT_VHOST` with identical text; tests replace them with a temp-tree pattern while `app_validate` still runs for real. Production behavior is unchanged.
- **Files modified:** `vps/agent/vpsctl`, `vps/agent/tests/test_leftovers.py`
- **Commit:** `c6d1fbc`

**2. [Rule 1 - Bug] cmd__run leaked the first lock when the second was busy**
- **Found during:** Task 1 (`-W error::ResourceWarning` on the owner-lock-busy test)
- **Issue:** `held = [try_lock(n) for n in ...]` never assigned `held` when a later `try_lock` raised `Busy`, so the already taken `heavy` lock file was only released by garbage collection.
- **Fix:** acquire in a loop that appends to `held`, so the existing release loop closes everything.
- **Files modified:** `vps/agent/vpsctl`
- **Commit:** `c6d1fbc`

**3. [Rule 2 - Missing critical] Validate the cleared spec before touching the item**
- **Found during:** Task 1 design review against RESEARCH "Clearing adopt.* before the archive is verified"
- **Issue:** with the plan's order (clear after removal) an invalid spec would fail only after the source was already gone.
- **Fix:** `_left_prepare` calls `_adopt_spec(owner, key, None)` once up front (result discarded) and refuses the job when the spec cannot be saved; the actual write is still last.
- **Files modified:** `vps/agent/vpsctl`
- **Commit:** `c6d1fbc`

**4. [Rule 2 - Missing critical] Manifest keeps the original adopt value**
- **Issue:** restoring `adopt.from` from `original_path` could change spelling (trailing slash).
- **Fix:** manifest gets `spec_value`; restore uses it, falling back to item id (unit) or original path.
- **Files modified:** `vps/agent/vpsctl`
- **Commit:** `c6d1fbc`

### Narrowings and notes (no scope change)

- `systemctl reset-failed` is scoped to the removed unit (`reset-failed <unit>`) instead of the plan's bare `reset-failed`, which would also clear the failed state of unrelated units.
- `leftover_guard` now takes the owner from the parent directory when the path does not exist (needed for restore, as the plan describes); existing callers pass existing paths, so their behavior is unchanged.
- `job_backup_all` purges before raising for failed backups but not on the early "Chưa có app nào" return.

**Total deviations:** 4 auto-fixed (1 blocking, 1 bug, 2 missing-critical), 3 narrowings. **Impact:** all in `vps/agent/vpsctl` and its tests; no scope change.

## Owner-accepted blocker (STATE.md override)

Plan-checker blocker "01-12: clearing/restoring `adopt.*` must pass the loaded spec as `old` to `app_validate`" is resolved by `_adopt_spec` and the tests above. The orchestrator-owned STATE.md line is marked resolved in the same close-out update.

## Authentication Gates

None.

## Issues Encountered

None. The known `metrics 1h: 61 mốc` flake in `unit.php` did not occur.

## Known Stubs

None.

## Threat Flags

None beyond the plan's threat model. T-01-26 (archive members, original_path guard, refuse if the path exists), T-01-45 (vhost_move transaction), T-01-46 (D-02 no-room rule and typed names re-checked by the agent), T-01-47 (probe, automatic restore) and T-01-30 (manifest records rule, reason, owner, spec_field, spec_value) are each covered by tests. No new network endpoint or dashboard route (Plan 01-13 adds PHP routes).

## Next Phase Readiness

- Plan 01-13 can call `leftover-trash <unit|vhost|dir|backup> <id>`, `leftover-delete <type> <id> <name>`, `trash-restore <tid>`, `trash-purge <tid> <name>` (all heavy) and `trash-list`.
- Nothing was run against the live VPS. Real systemd, nginx and dpkg behavior for mail-checker-api.service, the old mailchecker directory and the old vhost still needs the attended run with the owner's chat confirmation (D-07).

## Self-Check: PASSED

- FOUND: vps/agent/vpsctl, vps/agent/tests/test_leftovers.py
- FOUND commits: c6d1fbc, 44b26e6, e9b16e9, accdef2, 15d8007
- Golden fixtures unchanged (`git status --porcelain -- vps/agent/tests/golden` empty); 236 agent tests and 124 dashboard checks green.
