# Phase 1: Cleanup and agent foundation - Context

**Gathered:** 2026-12-12
**Status:** Ready for planning

<domain>
## Phase Boundary

Two deliverables, no visible change to how existing apps behave:

1. **Cleanup (CLEAN-01..03):** remove the FlashPanel-era leftovers on the lab VPS (old `mail-checker-api` unit, old mailchecker source dir, `/var/backups/vpsportal/baktest`) through a reusable "leftovers" flow in the panel, then mark the migration done in PROJECT.md.
2. **Agent foundation (CORE-01..08):** golden tests, one spec loader with in-memory upgrade, guarded config writes (`nginx -t` / `php-fpm -t` + restore + reload), repo code always as the app user with a memory cap, per-app and heavy-job locks, RAM/disk preflight before activation, agent version + supported types reported to the dashboard, server id captured once per multi-step deploy.

The big UI redesign (docs spec) is **Phase 01.1**, not this phase. UI work here is the minimum needed to expose cleanup and agent version; it should use the current design system and will be restyled in 01.1.

</domain>

<decisions>
## Implementation Decisions

### Cleanup of leftovers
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
  - **Owner amendment (2026-12-12, plan-phase):** the memory formula is replaced by the RESEARCH "extra instance" formula: need = min(MemoryMax, max(1.25 × current usage of the old instance, 150 MB)) + 150 MB margin; skip for static-only apps; disk rule unchanged. Constants are calibrated at the owner-attended deploy in plan 01-09.
- **Version skew (CORE-07):** `version` returns `{version, schema, drivers, types}`; dashboard shows agent version per server, hides unsupported types, and shows a warning (not a hard block) when the agent is older than the dashboard expects, with the `install-remote.sh` hint. No auto-update.
- **vpsctl packaging:** stays a **single file** in this phase (zipapp split is optional and not needed for the seam). Revisit only if the file becomes unmanageable.
- **Config guard (CORE-03):** one helper under a global `flock`: write temp → install → `nginx -t` (or `php-fpm<v> -t`) → on failure restore previous file and re-test → `reload` only (never restart) → verify with a real request where applicable.
- **Golden tests (CORE-01):** extend `vps/dashboard/tests/unit.php` (DRYRUN + env overrides) or add a Python test runner; snapshot rendered vhost/unit and DRYRUN activate/prepare logs for static + Python specs.
- **Server id in chain (CORE-08):** capture `ctx.cur()` once at chain start in `deployChain`/`vpsJob` (`apps.js`) and pass it through every step.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### Project scope
- `.planning/PROJECT.md` — core value, constraints (live site, reload not restart, `bibabibo` untouchable, VPS changes need confirmation)
- `.planning/REQUIREMENTS.md` — CLEAN-01..03, CORE-01..08
- `.planning/ROADMAP.md` §Phase 1 — success criteria

### Research
- `.planning/research/SUMMARY.md` — Phase 1/2 build order, pitfalls 1, 3, 4, 7, 8
- `.planning/research/ARCHITECTURE.md` — spec loader/upgrade, driver seam, activation transaction, existing-code audit with line refs, server-id bug in `apps.js`
- `.planning/research/PITFALLS.md` — config transaction helper, per-app user helper, locks, preflight

### Codebase maps
- `.planning/codebase/CONCERNS.md` — FlashPanel leftovers (unit, old dir, `baktest`), vpsctl modified/uncommitted history
- `.planning/codebase/ARCHITECTURE.md`, `.planning/codebase/TESTING.md`

### Historical notes
- `vps/PLAN.md` (~line 273–276) — how `baktest` was created and what remains

### UI (next phase, for awareness only)
- `docs/VPS Portal — Đặc tả UI UX.md` — Phase 01.1 spec; `docs/` is git-ignored locally, read from the working tree

</canonical_refs>

<code_context>
## Existing Code Insights

### Reusable Assets
- `backup_move(path, bdir)` (`vps/agent/vpsctl` ~1199): moves files into `BACKUP_DIR` — base for the trash move (add compression + manifest).
- `job_app_adopt_cleanup` (~2223): already removes the adopted unit (moves unit file to backup, `daemon-reload`, `reset-failed`) and deliberately keeps `adopt.from`; the new leftovers flow should reuse/generalise it.
- `cmd_inventory` (~706) + `audit`: inventory data source for the "Còn sót" list.
- `as_user(user, argv, …)` (~1609): already runs `uv` as the app user; extend with `systemd-run -p User= -p MemoryMax=` for capped runs.
- `nginx_test()` (~745): base for the guarded config helper.
- `cmd_job_start` (~888): already refuses a second `app-*` job for the same app and a second `apt` job — generalise into locks.
- `cmd_version` (~3711): returns only `{"version"}` — extend with schema/drivers/types.
- Dashboard: `ask()` confirm dialog with impact list (`core.js`), inventory rendering `renderInventory` with `sec()` sections (`manage.js`), job tray `followJob`.

### Established Patterns
- Long jobs via `systemd-run` + job files; DRYRUN + env overrides (`VPSCTL_STATE`, `VPSCTL_APPS_ROOT`, `VPSCTL_BACKUP_ROOT`) in tests.
- Allowlisted `COMMANDS` and `JOB_KINDS` with regex-checked args; new commands must follow this.
- vpsctl redeploy only via `bash vps/agent/install-remote.sh srv143` (pre-approved).

### Integration Points
- New job kinds: `leftover-trash`, `trash-restore`, `trash-purge` (names are planner's choice) registered in `JOB_KINDS` + dashboard `job` act.
- `apps.js` `deployChain` / `vpsJob` / `post(... id: ctx.cur())` for CORE-08.

</code_context>

<specifics>
## Specific Ideas

- Known leftovers to verify against the rules: unit `mail-checker-api.service`, the old mailchecker source dir (`adopt.from` of app `mailchecker`), `/var/backups/vpsportal/baktest` (~70 KB).
- Inventory currently shows `mail-checker-api.service` and "Panel khác: không thấy".

</specifics>

<deferred>
## Deferred Ideas

- "Cần chú ý" reminder for leftovers / trash about to expire — owner declined for now.
- Hard-block override for in-use items — declined (no override).
- Spec UI items (app on/off, deploy stepper, add-server wizard) — already placed in Phases 01.1 / 2 / 8.

</deferred>

---

*Phase: 01-cleanup-and-agent-foundation*
*Context gathered: 2026-12-12*
