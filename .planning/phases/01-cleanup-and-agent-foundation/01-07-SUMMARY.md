---
phase: 01-cleanup-and-agent-foundation
plan: 07
subsystem: infra
tags: [vpsctl, leftovers, trash, tar-gz, systemd, nginx, python-unittest]

requires:
  - phase: 01-03
    provides: load_spec / spec_names / spec_save (the only readers of spec files)
  - phase: 01-05
    provides: ConfigTxn / config_lock (not used here, reserved for Plan 01-12 vhost removal)
  - phase: 01-06
    provides: PROTECTED_USERS, repo_git (ownership-verified root git), GIT prefix
provides:
  - "leftovers (read-only listing by the D-04 rules) and trash-list commands"
  - "job kind leftover-trash (heavy, type backup) with detect -> guard -> blocks -> trash_put"
  - "leftover_guard, managed_uses/_overlaps, leftover_detect, leftover_blocks, trash_free, trash_put, cmd_leftovers, cmd_trash_list"
  - "TRASH_DIR/TRASH_KEEP/UNIT_DIR/NGX_CONFD/NGX_MAIN/LEFT_REF_GLOBS/LEFTOVER_ROOTS/LEFTOVER_TYPES/RE_TRASH_ID/RE_LEFT_UNIT/RE_LEFT_VHOST"
affects: [01-08, 01-09, 01-12, 01-13]

actuals:
  tokens: 17164
  tasks: 3
  commits: 5

plan_head_before: aae26a899fb9ee47d86e466060c74a064cd37b36
plan_head_after: e8adb2bae231d349ccca9c4e7694f8e539618e3f

tech-stack:
  added: []
  patterns:
    - "Detection returns candidates; every candidate must pass leftover_guard or is dropped (listing) / refused with reasons (job)"
    - "Dashboard sends only (type, id); the agent re-runs detection and derives the path itself"
    - "Archive pipeline tar | nice ionice gzip -1 into a .part, verified by gzip -t and tar -tzf, manifest then os.replace, only then rm -rf --one-file-system"
    - "Reference sources (nginx -T, units, cron, supervisor, specs, /proc) are read once per listing into a context dict; reasons name files, never quote lines"

key-files:
  created:
    - vps/agent/tests/test_leftovers.py
  modified:
    - vps/agent/vpsctl

key-decisions:
  - "Empty directory size is 0, not du's 4096 (du -sb counts the directory itself); _left_size handles it so the plan's size 0 truth holds"
  - "A unit named by a finished app's adopt.unit but pointing at an in-use or undecidable directory is NOT listed as unit-adopted; with no directory keys at all it is listed (spec evidence)"
  - "adopt.unit and adopt.vhost of an UNFINISHED adoption are never listed, even when their directory looks unused (live unit)"
  - "leftover_guard also refuses a dir that CONTAINS APPS_ROOT, in addition to inside APPS_ROOT"
  - "leftover_detect(keep_guarded=True) lets the job report guard reasons instead of the generic 'không còn là mục còn sót'"
  - "A commented-out path in an nginx/unit file still counts as a reference: over-blocking is the safe direction for D-05"

patterns-established:
  - "New list-literal git calls stay out of vpsctl: the origin-refs check goes through repo_git"
  - "Tests isolate every reference source (NGX_MAIN, LEFT_REF_GLOBS, UNIT_DIR, NGX_*, LEFTOVER_ROOTS) in a temp tree; /proc is the only real system source read"

requirements-completed: [CLEAN-01, CLEAN-02]

coverage:
  - id: D1
    description: "A leftover backup travels detect -> guard -> verified tar.gz + 0600 manifest -> source removed -> listed by trash-list, 7-day expiry"
    requirement: "CLEAN-02"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Tracer.test_tracer_orphan_backup_is_listed_trashed_and_shown_in_trash_list"
        status: pass
    human_judgment: false
  - id: D2
    description: "D-04 rule 1 general for units and vhosts with the owning-app exemption, adopt-dir and orphan-backup, attribution rules, never-flag guard"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Rules (23 tests)"
        status: pass
    human_judgment: false
  - id: D3
    description: "D-05 hard blocks listed and enforced in leftover-trash with every reason, owning app's adopt block exempt, no file content in any output"
    requirement: "CLEAN-01"
    verification:
      - kind: unit
        ref: "vps/agent/tests/test_leftovers.py#Blocks (29 tests)"
        status: pass
    human_judgment: false
  - id: D4
    description: "Behavior on the real VPS: mail-checker-api.service, the old mailchecker directory and baktest are found and refused/accepted correctly"
    requirement: "CLEAN-01"
    verification: []
    human_judgment: true
    rationale: "Local-only plan by instruction (no ssh, no install-remote.sh); real systemd, nginx and dpkg answers are only available on the live VPS, verified with the owner in the attended deploy of Plans 01-09 and 01-12 (D-07 confirmation applies)"

duration: 11min
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 07: Leftover detection, hard blocks and backup trash Summary

**`vpsctl leftovers` finds post-migration leftovers by the locked D-04 rules (general unit/vhost rule with the owning-app exemption, adopt-dir, orphan-backup), refuses anything still in use (D-05), and `leftover-trash backup` archives a leftover backup into a verified 7-day tar.gz trash with a 0600 manifest.**

## Performance

- **Duration:** about 11 min
- **Completed:** 2026-12-12
- **Tasks:** 3 (1 tracer, 2 auto/tdd)
- **Commits:** 5, measured from the ledger (base aae26a8): 3 feat, 2 test (RED)
- **Files:** 2 (`vps/agent/vpsctl`, new `vps/agent/tests/test_leftovers.py`)

## Accomplishments

- **Tracer (Task 1):** `leftover_guard` (realpath equality, no symlink or mount, per-type prefix allowlist, not in or containing `APPS_ROOT`, not a home directory, owner and home of `PROTECTED_USERS`, `dpkg -S`), `trash_put` (disk check du + 200 MiB with the "Xoá ngay" hint, `tar --numeric-owner --xattrs --acls | nice -n 19 ionice -c3 gzip -1` into a `.part`, `gzip -t` and `tar -tzf` verification, manifest via temp + `os.replace`, then `rm -rf --one-file-system`), `cmd_leftovers`, `cmd_trash_list`, job `leftover-trash` (heavy). Trash dir 0700, archive and manifest 0600, `expires_at - time == 604800`.
- **Rules (Task 2):** `managed_uses` / `_overlaps` on a "/" boundary ("/" is the ancestor of everything, `demo2` is not `demo`). Rule 1 for units (`unit-orphan`: effective `WorkingDirectory`/`RootDirectory` across the unit file and `<unit>.d/*.conf`, last assignment wins) and vhosts (`vhost-orphan`: every `root`/`alias` in sites-available, sites-enabled, conf.d unused). Attribution `unit-adopted` / `vhost-adopted`, `adopt-dir`, `orphan-backup`. The finished app's own `adopt.from/unit/vhost` is not a use, so `mail-checker-api.service` is listed. Directives with `%`, `~`, `$` are undecidable and never listed. `job_app_adopt_cleanup` is byte-identical.
- **Blocks (Task 3):** `leftover_blocks` collects every reason (unit active/enabled, `/proc` cwd/exe/root/fd/maps, `nginx -T` with a direct-file fallback when it fails, other units and drop-ins, cron, supervisor, other apps' specs, symlinks under apps and in sites-enabled, adopt-dir needs `state.active` and `refs/remotes/origin/*` through `repo_git`). The owning app's own `adopt` block is dropped before searching (Pitfall 10). The listing fills `blocks`/`refs`; the job refuses with all reasons before any archive.
- **Tests:** `Tracer` (4), `Rules` (23), `Blocks` (29): 56 new tests, 186 total, all green with `-W error::ResourceWarning`; `php vps/dashboard/tests/unit.php` 124 pass, 0 fail.

## Task Commits

1. **Task 1 (tracer): orphan backup end to end** - `7382384` (feat)
2. **Task 2 RED** - `0ec956f` (test); **GREEN: D-04 rules** - `9b12ef8` (feat)
3. **Task 3 RED** - `0c50862` (test); **GREEN: D-05 blocks** - `e8adb2b` (feat)

## TDD Gate Compliance

- **RED (Task 2)**, evidence `.gsd/tdd-evidence/01-07/task2-red.json` (ignored, removed with the tree): `gsd_run check tdd-red-evidence` returned `RED_EVIDENCE_OK` (`target_test_failed`, 17 of 23 `Rules` tests failing). Semantic assessment: target `test_unit_orphan_listed_even_if_directory_does_not_exist` failed on its assertion `[] != [("unit", "old-app.service", ...)]` because the rule did not exist; the 6 passing tests are the "must stay unlisted" cases that hold trivially before implementation.
- **RED (Task 3)**: `RED_EVIDENCE_OK`; target `test_process_with_cwd_inside_the_directory_blocks` failed on "thiếu lý do chứa 'tiến trình …' trong []" (blocks was empty), 22 `Blocks` tests failing on assertions.
- **GREEN** commits `9b12ef8` and `e8adb2b` follow their RED commits. No REFACTOR commit was needed.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 1 - Bug] Empty directory size was du's 4096, not 0**
- **Found during:** Task 2 (test `test_empty_orphan_backup_dir_has_size_zero`)
- **Issue:** `du -sb` counts the directory inode, so an empty orphan backup dir reported 4096, contradicting the plan truth "an orphan backup dir with no files is listed with size 0".
- **Fix:** `_left_size` returns 0 for an empty directory and otherwise `du(path, timeout=120)`; used by the listing and by `trash_put`.
- **Files modified:** `vps/agent/vpsctl`
- **Commit:** `9b12ef8`

**2. [Rule 2 - Missing critical] Never list the live unit/vhost of an unfinished adoption; refuse a dir that contains APPS_ROOT**
- **Found during:** Task 2 design review against D-04 "never flag a managed app"
- **Issue:** `adopt.unit` / `adopt.vhost` of an unfinished adoption name the live unit/vhost, and an `adopt.from` that is a parent of `APPS_ROOT` would pass the "inside APPS_ROOT" check.
- **Fix:** `_left_units` / `_left_vhosts` skip those names; `leftover_guard` refuses `_under(APPS_ROOT, path)` as well.
- **Files modified:** `vps/agent/vpsctl`
- **Commit:** `9b12ef8`

### Plan criteria that did not match the post-01-06 tree (no code change)

- Task 2 acceptance diff of `job_app_adopt_cleanup` is bounded by `def py_freeze`; Plan 01-06 inserted `PROTECTED_USERS` and `venv_version` between them, so the literal command prints those added lines. The function body itself is unchanged (verified by bounding the range at `^PROTECTED_USERS`, diff exit 0).
- Task 3 acceptance expects `grep -v '^#' vpsctl | grep -c '\["git"'` to print 2. The tree already prints 3 before this plan (`["git", "--version"]`, the `GIT` constant, and `res["git"] = gi`, the last a dict key that also matches the regex). This plan adds no `["git"` literal: the origin-refs check goes through `repo_git`, and the Plan 01-06 AST guard stays green.

**Total deviations:** 2 auto-fixed (1 bug, 1 missing-critical), 2 stale plan criteria noted. **Impact:** none on scope; all in `vps/agent/vpsctl`.

## Authentication Gates

None.

## Issues Encountered

None. The known `metrics 1h: 61 mốc` flake in `unit.php` did not occur.

## Known Stubs

None.

## Threat Flags

None beyond the plan's threat model. New surface is root-side only (read-only listing, and a job that removes a path the agent derived itself); no new network endpoint or dashboard route was added in this plan (Plan 01-12 adds the PHP routes).

## Next Phase Readiness

- Plan 01-12 widens `_leftover_args` to unit/dir/vhost, adds spec clearing, the owning-app lock, the nginx transaction and site probe, permanent delete on the "Xoá ngay" path, restore and purge. It can reuse `leftover_detect(keep_guarded=True)`, `leftover_blocks`, `trash_put` (the manifest already carries `spec_field`) and `TRASH_*`.
- Nothing was run against the live VPS. Real behavior (systemd, nginx -T, dpkg ownership of the old unit and vhost) still needs the attended run with the owner's chat confirmation (D-07).

## Self-Check: PASSED

- FOUND: vps/agent/vpsctl, vps/agent/tests/test_leftovers.py
- FOUND commits: 7382384, 0ec956f, 9b12ef8, 0c50862, e8adb2b
- Golden fixtures unchanged (`git status --porcelain -- vps/agent/tests/golden/` empty); 186 agent tests and 124 dashboard checks green.
