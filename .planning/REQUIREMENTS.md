# Requirements: DevPortal — VPS Portal

**Defined:** 2026-12-12
**Core Value:** Deploying and running an app on the VPS must be safe and boring: a deploy never takes a live site down (blue/green + health check, old version kept on failure), and the owner can see at a glance whether everything is fine.

## v1 Requirements

### Cleanup (CLEAN)

- [ ] **CLEAN-01**: Owner can remove the leftover `mail-checker-api` unit from the panel after a confirm dialog that lists what is removed, without affecting the live mailchecker app
- [ ] **CLEAN-02**: Owner can remove the old mailchecker source directory and the leftover `baktest` backups, each after confirmation
- [ ] **CLEAN-03**: Inventory no longer reports FlashPanel-era leftovers, and PROJECT.md marks the migration done

### Foundation (CORE)

- [ ] **CORE-01**: Existing apps (static + Python) deploy, activate and roll back exactly as before after the agent refactor (golden tests for rendered vhost/unit and DRYRUN activate/prepare logs pass, live mailchecker unchanged)
- [ ] **CORE-02**: Agent reads every app spec through one loader that upgrades old specs in memory and refuses to save a spec newer than it understands
- [ ] **CORE-03**: A broken nginx or php-fpm config is never left installed: every config write is tested (`nginx -t` / `php-fpm -t`), restored on failure, and applied with reload (never restart)
- [ ] **CORE-04**: Commands that run repo code (composer, artisan, npm, wp-cli, app hooks) run as the app's own Linux user with a memory cap, never as root
- [ ] **CORE-05**: Only one heavy job and one deploy per app run at a time; a second request shows "another operation is running"
- [ ] **CORE-06**: Activation refuses to start when free memory or disk is too low for the new release, with a clear message, and the old release keeps serving
- [ ] **CORE-07**: Dashboard shows the agent version and supported app types per server, and hides app types the agent on that server does not support
- [ ] **CORE-08**: A multi-step deploy started on one server keeps sending every step to that server even if the owner switches servers mid-deploy

### Deploy experience (DEPL)

- [ ] **DEPL-01**: Owner can see deploy history per app, including failed deploys (commit, trigger, start time, duration, result, release id)
- [ ] **DEPL-02**: Owner can open the full log of any past deploy from the history, even after other jobs have run
- [ ] **DEPL-03**: Owner can roll back to a previous release from the history; for apps with migrations the dialog states that the database is not rolled back
- [ ] **ENV-01**: Owner can view an app's environment variables with values masked by default and reveal one at a time
- [ ] **ENV-02**: Owner can add, edit and delete variables; the file is written atomically with mode 0640 and values never appear in job logs
- [ ] **ENV-03**: "Save" stores changes only; "Save and apply" re-activates the current release through the normal blue/green + health check path (old release keeps serving on failure)
- [ ] **ENV-04**: For apps with build-time variables (e.g. `NEXT_PUBLIC_*`), the UI marks them as "needs rebuild" and does not pretend applying them is enough

### Create-app wizard (WIZ)

- [ ] **WIZ-01**: Owner can create an app by choosing a type card and filling 2–5 fields, without writing JSON
- [ ] **WIZ-02**: Presets per type (memory limit, health path, start command, shared paths, runtime version) come from the agent, so dashboard JS has no type knowledge
- [ ] **WIZ-03**: Validation happens in the agent; field errors are shown next to the field in Vietnamese
- [ ] **WIZ-04**: Before creating, a review step lists everything that will be created (user, dirs, units, pool, vhost, DB, ports)
- [ ] **WIZ-05**: Only runtimes installed on that server are selectable; a missing runtime offers the existing install job
- [ ] **WIZ-06**: JSON editing stays available as "Nâng cao" and goes through the same agent validation
- [ ] **WIZ-07**: Creation that fails halfway can be cleaned up or resumed from the panel; nothing half-created is left serving traffic

### Node API / worker (NODE)

- [ ] **NODE-01**: Owner can deploy a Node API app behind nginx with blue/green + health check, using a chosen Node major (24 default, 26 allowed, 22 with EOL warning)
- [ ] **NODE-02**: Owner can deploy a Node worker with no HTTP port; deploy stops the old process gracefully then starts the new one, and health = active N seconds without restarts
- [ ] **NODE-03**: An app can have background workers and scheduled tasks (systemd timers) in addition to its web part; workers restart on deploy and rollback
- [ ] **NODE-04**: Every Node process has a memory cap and heap limit; a worker or timer failure raises an alert like a web app failure
- [ ] **NODE-05**: Deleting a Node app removes its units, timers, vhost and (if chosen) its DB

### Plain PHP (PHP)

- [ ] **PHP-01**: Owner can deploy a plain PHP app from git with its own PHP-FPM pool (ondemand, unix socket, own user, memory limits) on a chosen installed PHP version
- [ ] **PHP-02**: A PHP release is health-checked before traffic switches to it; on failure the old release keeps serving
- [ ] **PHP-03**: After a switch, PHP serves the new code immediately (no stale opcache) without reloading other apps' pools
- [ ] **PHP-04**: Writable dirs live in `shared/` and survive deploys; PHP execution in upload dirs is denied
- [ ] **PHP-05**: Deleting a PHP app removes its pool, vhost, user and (if chosen) DB

### Laravel (LARA)

- [ ] **LARA-01**: Owner can create a Laravel app; the panel generates `APP_KEY` once and keeps `.env` and `storage/` shared across releases
- [ ] **LARA-02**: Deploy installs vendor (CI artifact preferred, capped on-server fallback), runs `storage:link`, `optimize`, then `migrate --force` after an automatic DB backup
- [ ] **LARA-03**: Laravel health check uses `/up` before switching
- [ ] **LARA-04**: Queue worker runs as a systemd unit and is restarted after every switch and rollback
- [ ] **LARA-05**: Scheduler runs `schedule:run` every minute from exactly one systemd timer
- [ ] **LARA-06**: Backups include the DB and `storage/app` with size guard and excludes (cache, logs)

### Node SSR (SSR)

- [ ] **SSR-01**: Owner can deploy a Next.js (standalone) or Nuxt (node-server) app built in CI; the agent refuses an artifact missing `server.js`/`.output`, static assets or `public`
- [ ] **SSR-02**: Blue/green with warm-up-tolerant health check; pages opened before a deploy still load their static chunks after it
- [ ] **SSR-03**: Memory preflight accounts for both releases running during the switch; owner can choose "stop old first" if memory is short
- [ ] **SSR-04**: Generated CI workflow assembles the artifact correctly (standalone + `public` + `.next/static`, no `.env*`) and keeps Server Actions key / `deploymentId` stable across releases

### WordPress (WP)

- [ ] **WP-01**: Owner can create a git-managed WordPress site: theme/plugins come from the repo and deploy as releases with rollback like other apps
- [ ] **WP-02**: Core is installed/pinned by the deploy (wp-cli as the app user), `wp-config.php` and `wp-content/uploads` are shared, and admin-side file edits/updates are disabled
- [ ] **WP-03**: WP-Cron is disabled and run by a systemd timer
- [ ] **WP-04**: Backups include DB and uploads; PHP execution in uploads is denied

### CI (CI)

- [ ] **CI-01**: Generated GitHub Actions workflows use `actions/checkout@v7`, `actions/setup-node@v7` and Node 24, with per-type build steps (Node, SSR, Laravel/PHP, WordPress)

### Multi-server & UX (MULTI / UX)

- [ ] **MULTI-01**: Each server has a stable id used for local state, known_hosts, backups and job tracking; every action carries it and the dashboard rejects responses for a different server
- [ ] **MULTI-02**: Adding a server requires confirming its host key fingerprint; a changed host key blocks actions until the owner confirms
- [ ] **MULTI-03**: Every confirm dialog for a destructive action shows the server name
- [ ] **MULTI-04**: An agent older than the dashboard expects shows a banner with the update command
- [ ] **UX-01**: Hard-to-use spots found while building and using the sample apps are collected and fixed in a dedicated pass

## v2 Requirements

Deferred. Tracked but not in current roadmap.

- **DEPL-04**: Live step-by-step progress (stepper with per-step duration) during deploy
- **SSL-01**: DNS check (A/AAAA of domain and aliases vs server IP, port 80) before issuing SSL
- **SSL-02**: ACME reachability probe from the local dashboard
- **PKG-01**: Move PHP installs from frozen `ppa:ondrej/php` to `packages.sury.org`; version-aware extension list (no opcache package for 8.5+) — needed before PHP 8.5+ or Ubuntu 24.04
- **OS-01**: Plan Ubuntu 22.04 → 24.04 upgrade before standard support ends (May 2027)
- **WIZ-08**: Server memory budget view in the wizard (free RAM vs estimated cost of the new app)
- **WIZ-09**: Wizard drafts and settings history
- **WP-05**: Classic in-place WordPress mode (admin updates, wp-cli update job with snapshot)
- **LARA-07**: Laravel maintenance mode toggle

## Out of Scope

| Feature | Reason |
|---------|--------|
| Fleet dashboard, provisioning blank VPS, moving apps between servers | Only 2–3 servers; per-server view is enough |
| Docker, PM2, Supervisor | systemd is the only supervisor; Docker costs RAM on 2GB |
| Octane, Horizon, Reverb, FrankenPHP, Swoole | Long-lived PHP conflicts with release swaps and RAM budget |
| Building frontends on the VPS | Builds exhaust 2GB; CI builds artifacts |
| Free-form deploy scripts run as root, web terminal, inbound deploy webhook | Breaks the allowlisted-agent security model |
| Raw nginx vhost editing | Vhosts are rendered and tested by the agent |
| DNS-01 / wildcard certs with provider API tokens | No DNS provider integration |
| Apache / OpenLiteSpeed, mail/DNS servers, file manager, teams, billing | Not needed for a personal lab |

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| CLEAN-01 | Phase 1 | Pending |
| CLEAN-02 | Phase 1 | Pending |
| CLEAN-03 | Phase 1 | Pending |
| CORE-01 | Phase 1 | Pending |
| CORE-02 | Phase 1 | Pending |
| CORE-03 | Phase 1 | Pending |
| CORE-04 | Phase 1 | Pending |
| CORE-05 | Phase 1 | Pending |
| CORE-06 | Phase 1 | Pending |
| CORE-07 | Phase 1 | Pending |
| CORE-08 | Phase 1 | Pending |
| DEPL-01 | Phase 2 | Pending |
| DEPL-02 | Phase 2 | Pending |
| DEPL-03 | Phase 2 | Pending |
| ENV-01 | Phase 2 | Pending |
| ENV-02 | Phase 2 | Pending |
| ENV-03 | Phase 2 | Pending |
| ENV-04 | Phase 6 | Pending |
| WIZ-01 | Phase 3 | Pending |
| WIZ-02 | Phase 3 | Pending |
| WIZ-03 | Phase 3 | Pending |
| WIZ-04 | Phase 3 | Pending |
| WIZ-05 | Phase 3 | Pending |
| WIZ-06 | Phase 3 | Pending |
| WIZ-07 | Phase 3 | Pending |
| NODE-01 | Phase 4 | Pending |
| NODE-02 | Phase 4 | Pending |
| NODE-03 | Phase 4 | Pending |
| NODE-04 | Phase 4 | Pending |
| NODE-05 | Phase 4 | Pending |
| PHP-01 | Phase 5 | Pending |
| PHP-02 | Phase 5 | Pending |
| PHP-03 | Phase 5 | Pending |
| PHP-04 | Phase 5 | Pending |
| PHP-05 | Phase 5 | Pending |
| LARA-01 | Phase 5 | Pending |
| LARA-02 | Phase 5 | Pending |
| LARA-03 | Phase 5 | Pending |
| LARA-04 | Phase 5 | Pending |
| LARA-05 | Phase 5 | Pending |
| LARA-06 | Phase 5 | Pending |
| SSR-01 | Phase 6 | Pending |
| SSR-02 | Phase 6 | Pending |
| SSR-03 | Phase 6 | Pending |
| SSR-04 | Phase 6 | Pending |
| WP-01 | Phase 7 | Pending |
| WP-02 | Phase 7 | Pending |
| WP-03 | Phase 7 | Pending |
| WP-04 | Phase 7 | Pending |
| CI-01 | Phase 4 | Pending |
| MULTI-01 | Phase 8 | Pending |
| MULTI-02 | Phase 8 | Pending |
| MULTI-03 | Phase 8 | Pending |
| MULTI-04 | Phase 8 | Pending |
| UX-01 | Phase 8 | Pending |

**Coverage:**
- v1 requirements: 55 total
- Mapped to phases: 55
- Unmapped: 0 ✓

**Placement notes:**
- ENV-04 is listed under Deploy experience but maps to Phase 6, where build-time variables (`NEXT_PUBLIC_*`) first exist.
- CI-01 maps to Phase 4, the first runtime phase, so generated workflows use Node 24 from the start. Phase 4 sets up the per-type build-step structure and ships the Node step. LARA-02, SSR-04 and WP-01 exercise the PHP/Laravel, SSR and WordPress steps.
- DEPL-03's migration warning is built in Phase 2 (checked with a test spec) and exercised on a real Laravel app in Phase 5.

---
*Requirements defined: 2026-12-12*
*Last updated: 2026-12-12 after roadmap creation (traceability filled)*
