---
phase: 01-cleanup-and-agent-foundation
plan: 02
subsystem: dashboard
tags: [javascript, node-test, fake-dom, deploy-chain, agent-version, core-08, core-07]

requires:
  - phase: 01-cleanup-and-agent-foundation
    provides: "Plan 01-01: php unit.php gate already runs node --test over vps/dashboard/tests/"
provides:
  - "Deploy chain pinned to the server selected at the click (every request, refresh only for the same server)"
  - "Server id captured before the first await for deploy, activate, app jobs, spec save, app delete, power, CI, service and install jobs"
  - "agent.js pure helpers: AGENT_MIN, verCmp, agentInfo, visibleTypes"
  - "Server menu + switcher show agent version and supported types; non-blocking old-agent banner"
  - "?part=servers returns last.version and last.types from the status cache"
  - "fake-dom.mjs: installFakeDom() Proxy DOM + fetch recorder to import dashboard modules under node"
affects: [01-03, 01-12, 01-13]

actuals:
  tokens: 5813
  tasks: 3
  commits: 3

plan_head_before: 350c73da773a093870104f96e0b321d6ea27c6c9
plan_head_after: 033bfb7bce777a2f49335090e982c31612392478

tech-stack:
  added: []
  patterns:
    - "Capture-once server id: const srv = ctx.cur() before the first await, thread it through every request, refresh only when srv === ctx.cur()"
    - "node:test + Proxy fake DOM (setInterval/setTimeout clamped to 5 ms, tracked and cleared in dispose())"

key-files:
  created:
    - vps/dashboard/assets/js/agent.js
    - vps/dashboard/tests/fake-dom.mjs
    - vps/dashboard/tests/chain.test.mjs
    - vps/dashboard/tests/agent.test.mjs
  modified:
    - vps/dashboard/assets/js/apps.js
    - vps/dashboard/assets/js/apppage.js
    - vps/dashboard/assets/js/manage.js
    - vps/dashboard/assets/js/app.js
    - vps/dashboard/index.php

key-decisions:
  - "visibleTypes keeps everything when no status is known yet (unknown), so a cold dashboard never hides app types; an old agent falls back to static + python"
  - "Old-agent update hint uses root@<host> as the install-remote.sh target (the panel user cannot run it)"
  - "Switcher version label is refreshed from the live status as well as from the cached ?part=servers value"
  - "newAppTemplate(types) is exported from apps.js so type hiding is testable without a dialog"

requirements-completed: [CORE-08, CORE-07]

coverage:
  - id: D1
    description: "A deploy chain started on server A sends every request with id A even after the selection changes; the end-of-chain refresh only runs for the same server"
    requirement: "CORE-08"
    verification:
      - kind: unit
        ref: "vps/dashboard/tests/chain.test.mjs (6 tests: switch, build+upload, A-B-A, o.srv, empty selection, ordering)"
        status: pass
    human_judgment: false
  - id: D2
    description: "Every other server-scoped gesture (dialogs, spec save, delete, power, CI, service, install jobs) captures the server at the click"
    requirement: "CORE-08"
    verification:
      - kind: command
        ref: "grep acceptance: const srv = in apppage.js (3) and manage.js (2); no post('job'|'app-save', { id: ctx.cur() in apppage.js"
        status: pass
    human_judgment: true
    rationale: "The dialog and click handlers need a real browser to exercise; only the deploy chain is covered by node tests"
  - id: D3
    description: "Agent version and supported types shown in the server menu and switcher; old agent gets a banner, nothing is blocked; unsupported types hidden from the Thêm app template"
    requirement: "CORE-07"
    verification:
      - kind: unit
        ref: "vps/dashboard/tests/agent.test.mjs (7 tests)"
        status: pass
    human_judgment: true
    rationale: "Banner, menu row and switcher label rendering in app.js are not exercised by node tests; needs a visual check against a real agent"

duration: 2h 33m wall clock including an API rate-limit pause (active work roughly 40 min)
completed: 2026-12-12
status: complete
---

# Phase 1 Plan 02: Server-pinned deploy chain and agent version display Summary

**A deploy chain now sends every request to the server it was started on (proven by node tests that fail on the old code), and the dashboard shows each agent's version and supported app types with a non-blocking old-agent warning.**

## Performance

- **Tasks:** 3 (1 tracer, 2 auto/tdd), all committed individually
- **Commits:** 3 task commits, measured from the ledger (base 350c73d)
- **Files:** 4 created, 5 modified
- **Duration:** wall clock includes a rate-limit pause; see frontmatter

## Accomplishments

- `deployChain` computes `const srv = o.srv ?? ctx.cur()` first; a falsy `srv` shows a toast and sends nothing. `vpsJob(srv, …)`, `waitJob(kind, id, srv)`, `app-build` and `app-upload` all use it, and `loadApps()` / `changed(name)` run only when `srv === ctx.cur()`.
- Capture at the gesture: `deployDialog`, `editApp` (+ `scanToSpec`), `ciAction`, `power`, `startJob`, `phpExtDialog`, `svcAction` in the apps/manage modules; `act`, `saveSpec`, `deleteDialog` in `apppage.js`. `trayAdd(title, key, extra, srv)` and `followJob(job, title, open, srv)` accept an explicit server, so the tray item and job polling follow the starting server.
- `agent.js` (no imports): `verCmp`, `agentInfo`, `visibleTypes`, `AGENT_MIN = '0.9.0'`. `app.js` shows `<version> · loại app: …` (plus a "cũ" tag) in the server menu, an `Agent cũ` banner with the `bash <installer> root@<host>` command when the status is live and old (connection error keeps priority), and ` · vpsctl <version>` on each switcher option. `index.php` adds `version`/`types` to `?part=servers` `last`.
- Thêm app template is built by `newAppTemplate(types)`; with static + python it is the same object content and key order as the old `TEMPLATE`.
- Test infrastructure: `fake-dom.mjs` + `chain.test.mjs` (6 tests) + `agent.test.mjs` (7 tests, including the template).

## Task Commits

1. **Task 1 (tracer): deployChain keeps its server, node test proves it** - `2deb7bd` (fix)
2. **Task 2: capture the server at every gesture** - `786efa0` (fix)
3. **Task 3: agent version/types, old-agent warning, type hiding** - `033bfb7` (feat)

## Measurements

- `node --test vps/dashboard/tests/`: 13 tests, 13 pass, 0 fail (chain 6, agent 7), about 0.2 s of test time.
- `php vps/dashboard/tests/unit.php`: 116 pass, 0 fail (unchanged from 01-01; the node check counts as one gate entry). `php -l vps/dashboard/index.php`: no syntax errors.
- Tracer gate: the first version of chain.test.mjs was run against the unfixed `apps.js` and failed with `actual: ['srv-a', 'srv-b']` before the fix, then passed.

## Mutation check (required by Task 1)

Each change was applied temporarily to the fixed `apps.js`, the test run, then the file restored from a copy (final run green, 2 chain tests at that point):

| Mutation | Result |
|----------|--------|
| `app-upload` post `id: srv` back to `ctx.cur()` | "build local + upload" test failed (1 pass, 1 fail) |
| `vpsJob` post `id: srv` back to `ctx.cur()` | both tests failed |
| job poll query back to live `sid()` | both tests failed |

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing critical functionality] `svcAction` and `phpExtDialog` also captured**
- **Found during:** Task 2
- **Issue:** `svcAction` (service stop/restart on a prod server) read `ctx.cur()` after `await ask(...)`, same race as the listed sites. `phpExtDialog` passed the live selection after its dialog closed.
- **Fix:** capture `srv` before the first await; `startJob` takes an optional `srv` (default captured at call time); `ctx.reload()` only when still on the same server.
- **Files modified:** vps/dashboard/assets/js/manage.js
- **Commit:** 786efa0

**2. [Rule 3 - Blocking] `saveSpec`/`deleteDialog` capture inside the function, not by parameter**
- **Found during:** Task 2 acceptance check
- **Issue:** The acceptance grep needs at least two `(const|let) srv = ` in `apppage.js`; passing `srv` as a parameter from `act` left only one.
- **Fix:** both functions capture `const srv = ctx.cur()` themselves at the start of the gesture.
- **Commit:** 786efa0

**3. [Rule 2 - Missing critical functionality] Same-server guards on follow-up work**
- `editApp` save, `ciAction`, `power`, `saveSpec` and the delete-job `done` handler skip their UI reload (or the `location.hash` jump) when the selection has since changed, so a result from server A never repaints server B's page.

### Plan details settled by the executor

- `fake-dom.mjs` clamps `setInterval`/`setTimeout` delays to 5 ms and clears all timers in `dispose()` rather than using `mock.timers`; the whole chain suite finishes in well under 1 s.
- `chain.test.mjs` has 6 tests instead of the plan's minimum of 4 (adds a build+upload chain and an explicit `o.srv` case); `agent.test.mjs` has 7 (adds a template test through `newAppTemplate`).

**Total deviations:** 3 auto-fixed (2 Rule 2, 1 Rule 3). **Impact:** all within the plan's files; no scope change.

## Deferred Issues

`backup.js` (`startJob`, `backup-push`) and `monitor.js` (`monitor-install`) have the same read-after-await race but are outside this plan's `files_modified`. Logged in `deferred-items.md` in this phase directory; restore-from-backup on the wrong server is the one worth scheduling.

## Known Stubs

None.

## Threat Flags

None. T-01-03 (wrong-server tampering) is mitigated and covered by `chain.test.mjs`. T-01-04 (XSS): every version, type list, host and installer string reaches HTML through `esc()` (banner, menu row, switcher option, Thêm app muted line).

## Issues Encountered

- The first run of the work was interrupted by an API rate limit; it resumed from the uncommitted Task 2 edits after verifying they matched the plan.

## Next Phase Readiness

Plan 01-03 can add `schema`, `types`, `drivers` to the agent `version`/`status` output and the banner will clear itself for agents at 0.9.0 or newer. Phase 3's wizard can import `visibleTypes` and `newAppTemplate`. The agent-side `version` is still `0.8.2` until 01-03, so a dashboard against the live VPS shows the old-agent banner by design.

## Self-Check: PASSED

- FOUND: vps/dashboard/assets/js/agent.js, vps/dashboard/tests/fake-dom.mjs, vps/dashboard/tests/chain.test.mjs, vps/dashboard/tests/agent.test.mjs
- FOUND commits: 2deb7bd, 786efa0, 033bfb7 (ancestors of HEAD)
- Acceptance greps re-run: `o.srv` 2, `vpsJob(srv` 4, `function waitJob(kind, id, srv` 1, `const srv =` apppage 3 / manage 2, `followJob(job, title, open = true, srv` 1, `AGENT_MIN = '0.9.0'` 1, `from './agent.js'` 1, `visibleTypes` in apps.js 2, `'types' => ` 1
