# Project Research Summary

**Project:** VPS Portal (devportal), subsequent milestone
**Domain:** Self-hosted single-VPS deploy panel (PHP dashboard on the owner's machine, SSH to 2-3 VPS, allowlisted root agent `vpsctl`, nginx + systemd, no Docker), 2 GB / 1 vCPU Ubuntu 22.04 host with a live production site
**Researched:** 2026-12-12
**Confidence:** MEDIUM-HIGH

## Executive Summary

VPS Portal is a personal, single-admin deploy panel in the same class as Laravel Forge, RunCloud, CloudPanel, Vito and Cipi, with two constraints the reference panels do not share: no Docker, and a 2 GB box where a build can take down the live site. Panels in this class share one shape: a type-aware create-app wizard with per-type defaults, zero-downtime releases behind a health check, systemd as the only supervisor, and CI (not the server) producing artifacts. The existing codebase already has most primitives (blue/green on a port pair, release dirs, `shared` files, undo-based rollback, job runner, backups), so the milestone mainly generalises them.

Recommended approach: first build a safety net and a driver seam inside `vpsctl` (golden render tests, spec schema v2 with lazy upgrade, `driver_for(spec)` instead of ~14 scattered `s["python"]` branches), then a transactional activation (candidate, verify, switch, settle, commit) with a port allocator, per-app locks and capability negotiation. Then deliver visible wins on existing apps (deploy history, live step progress, DNS check before SSL, env editing), then the wizard shell, then runtimes in order of increasing risk: Node API/worker, plain PHP-FPM pool, Laravel, Node SSR, WordPress last.

Key risks: memory (builds and blue/green overlap on 2 GB), silent stale or broken state (opcache with symlink swaps, workers on old code, bad nginx or php-fpm files left in place, migrations ahead of the old release), and security (root running repo code, unvalidated wizard input rendered into root-owned unit and vhost files, host-key trust for extra servers). One external deadline: `ppa:ondrej/php` is frozen and must be replaced by the Sury apt repo before new PHP work; Ubuntu 22.04 standard support ends May 2027.

## Key Findings

### Recommended Stack

Only what is new. Versions verified on 2026-12-12; memory figures are estimates.

- **PHP from packages.sury.org/php** (default 8.4; allow 8.3/8.4/8.5; 8.6 opt-in). Replaces frozen ppa:ondrej/php. One PHP version per server is the RAM-efficient default. PHP 8.5+ has no `phpX.Y-opcache` package: extension list must be version-aware.
- **Laravel 13** (support 12 with warning). Built-in `/up` health route = blue/green health path.
- **Node from /opt/node/<major>** (default 24 LTS; allow 26 LTS; warn on 22, EOL 2027-04-30). Units call `/opt/node/<major>/bin/node` directly. Install `libatomic1` for Node 25+.
- **systemd units and timers** (no PM2, no Supervisor): template unit per release, slice per app, `MemoryMax`, `MemoryHigh`, `AccuracySec=1s` timers.
- **nginx 1.18 (jammy)**: PHP vhost uses `fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name`; avoid `http2 on;`.
- **Composer 2.11.x, WP-CLI 3.0.1 (fallback 2.12.0)**: phars with SHA verification, run only as the app user via `runuser -u <app>`; never root, never `--allow-root`.
- **Always call versioned binaries** (`/usr/bin/php8.4`), never bare `php`.
- **Build side (GitHub Actions):** `actions/checkout@v7`, `actions/setup-node@v7` (Node 24), `shivammathur/setup-php@v2`, runner pinned to `ubuntu-22.04`. `vps/dashboard/lib/ci.php` still emits `@v4` and Node 22; both need updating.
- **App-side libraries** (wizard only): Next.js 16.5.x standalone, Nuxt 4.7.x (`.output/server/index.mjs`). Not recommended: Horizon, Octane, FrankenPHP, Swoole, PM2, Supervisor, Docker.

### Expected Features

**Must have (table stakes):**
- Type-aware create-app wizard: type cards, 2-5 fields per type, Advanced disclosure keeps JSON, review step listing everything to be created. Validation stays in `vpsctl`.
- Per-type presets served by the agent (memory, health path, start command, shared paths, runtime versions).
- Only installed runtimes selectable, with "install now" reusing existing install jobs.
- Deploy history per app including failed deploys (what, when, duration, trigger, status, release id, log). Today history is release dirs (successes only) and job logs are pruned to 40 across all kinds, so it needs its own durable store.
- Per-deploy log viewer and live step progress (structured step markers from one helper, parsed into a stepper).
- DNS check before SSL: A/AAAA for domain and every alias, compare with server IP, flag wrong AAAA, check port 80. Gates SSL button; "continue anyway" allowed.
- Env editing (get/set on shared env file, atomic write, mode 0640, masked values, never in logs). "Save and apply" = safe re-activation of current release, never an in-place restart.
- Rollback from deploy history, with Laravel warning that migrations are not reverted.
- Deploy failure keeps old release and alerts (acceptance criterion for every new type).
- Per-app resource limits by default (`MemoryMax`, FPM `ondemand`, Node heap flag).
- Laravel baseline: composer install, `migrate --force`, storage link, shared `.env`/`storage`, queue worker, scheduler.
- Node API/worker; Node SSR with CI bundle upload and warm-up-tolerant health; plain PHP and WordPress with wp-cli install and backups of `wp-content` plus DB.
- Delete app covering new artifacts (pool, timers, worker units, DB user).
- Multi-server: server chip everywhere, agent version shown, mismatch banner.

**Should have (differentiators):** server memory budget view in the wizard; dry-run artifact list (`VPSCTL_DRYRUN` exists); stepper with per-step duration; ACME probe from local dashboard (v1.x); Laravel maintenance toggle, settings history, wizard drafts (later).

**Defer / out of scope:** Horizon, Reverb, Octane; DNS-01 and wildcards; free-form deploy script editor, inbound webhooks, web terminal; building frontends on VPS; PM2/Supervisor; Docker; fleet dashboard; branch previews; raw nginx editing; provisioning blank VPS.

### Architecture Approach

Introduce a runtime-driver seam inside `vpsctl`. An app is components, not a flat type: optional `web`, zero or more `workers[]` (no port), zero or more `schedule[]` timers, and `hooks`. Four drivers suffice (`static`, `process` with `python`/`node` profiles, `php`); presets (`laravel`, `wordpress`, `nextjs`, `nuxt`, `express`, `worker`) are spec templates served by the agent. Dashboard PHP and JS stay type-agnostic.

**Major components:**
1. **Dashboard PHP + JS**: rendering, polling, chain sequencing, per-server UI state. Forwards validated argv only.
2. **Agent spec layer** (`load_spec()`, upgrade chain, `app-validate` dry run, `app-presets`, `version` with schema/drivers/runtimes). Declares, never touches the system.
3. **Lifecycle layer**: activation transaction (candidate, pre-activate hooks, verify, switch nginx, flip `current`, settle, commit), each step pushing an undo. No per-runtime branches.
4. **Drivers** (`static`, `process`, `php`): runtime deps, unit/pool lifecycle, health, vhost fragments, quiesce. Never write vhost or reload nginx themselves.
5. **Render layer**: pure functions (vhost, unit, timer, fpm pool), golden-tested.
6. **Platform layer**: `run`/`as_user`, systemd, guarded `nginx -t` and `php-fpm -t` before reload, locks, port registry.

**Patterns:** PHP uses root-swap (nginx root = `releases/<rel>/public`, no `current` symlink in request path). Workers and schedulers are singleton units at `current/`, restarted after web switch, liveness = "active N seconds and `NRestarts` unchanged". Blue/green only for HTTP apps. Spec schema v2 is additive with lazy upgrade, and refuses to mutate a spec newer than the agent.

**Known bug:** `deployChain`/`vpsJob` in `apps.js` read `ctx.cur()` at every step; switching server mid-deploy sends later steps to another server. Capture server id once at chain start.

**Build order:** safety net and seam (no behaviour change) -> wizard shell -> Node components and driver -> plain PHP driver -> Laravel preset -> Node SSR preset -> WordPress preset -> UX and multi-server hardening.

### Critical Pitfalls

1. **Builds exhaust 2 GB; OOM kills MySQL or the live site.** Nothing heavier than `tar`, `ln`, `systemctl` and short artisan commands on the VPS; CI builds vendor and assets. Any fallback runs in `systemd-run` with `MemoryMax`, `MemorySwapMax=0`, `CPUWeight`, `OOMScoreAdjust=500`, plus a global heavy lock. Preflight refuses blue/green when `MemAvailable` is below 2 x `MemoryMax` plus margin.
2. **Symlink swap serves stale PHP.** Pass `$realpath_root` in fastcgi params; no FPM reload after deploys; `opcache.validate_timestamps=1` globally (opcache is system-scoped, not per pool). Add a two-release marker test.
3. **Root runs repo code; root-owned files break apps later.** One Linux user per app; every release-dir command via one helper (`runuser` or `systemd-run -p User=`); extract with `--no-same-owner` into staging; never follow symlinks in root chown/chmod/restore; per-pool `open_basedir` with real paths. Build this helper first.
4. **Bad nginx or php-fpm file stays and takes sites down on the next reload or reboot.** One transactional helper under global `flock`: temp write, install, `nginx -t`, restore-and-retest on failure, `reload` (never `restart`). Same for pool files via `php-fpm<v> -t`. Never write a 443 block before the cert exists; prefer `certbot certonly --webroot`.
5. **Migrations run ahead of the still-serving old release; MySQL DDL is not transactional.** `--force --no-interaction` with job timeout; pre-migrate dump recorded in the release record; expand/contract stated in wizard; rollback UI says "code rolled back, database NOT rolled back"; per-app deploy lock.
6. **Queue workers keep old code; scheduler runs twice or never.** Do not rely on `queue:restart`. Restart worker unit explicitly after swap and on rollback (`--max-time`, `--memory`, `Restart=always`, `TimeoutStopSec` above longest job). One scheduler mechanism: systemd timer, `OnCalendar=minutely`, `AccuracySec=1s`, oneshot `schedule:run`.
7. **Wizard input rendered unvalidated into unit, nginx and pool files.** Authoritative validation in `vpsctl` with one `validate-spec` command shared by wizard and JSON path; canonical slug plus reserved names; strict env encoders (reject newline/NUL; handle `%` and `$` for systemd); no free-form commands in root units; `realpath` checks on docroots. JS validation is advisory.
8. **Multi-server confusion: wrong-server actions, host-key trust, version skew.** Immutable `server_id` for state dirs, known_hosts, ControlPath, backups, job ids; every POST carries `server_id` and server rejects mismatches; add-server requires explicit fingerprint confirmation; key change is a hard stop; `version`/`capabilities` handshake gates options.
9. **Blue/green applied to workers; port collisions.** Strategy `bluegreen | recreate` per component; workers default to stop-then-start with liveness; single port allocator checking `ss -ltn`; bind check asserting 127.0.0.1.
10. **Next standalone missing `public/` and `.next/static`; `NEXT_PUBLIC_*` baked at build; `.env` leaking into artifacts.** CI assembles artifact explicitly; VPS verifies required files before activation; env split into build-time and runtime; exclude `.env*`; `HOSTNAME=127.0.0.1`; `node server.js`, never `npm start`; fixed `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` and `deploymentId`; keep previous release's static chunks during overlap.

Moderate: FPM `dynamic` defaults and unmeasured `max_children` (use `ondemand`, 2-3, measure RSS); WordPress modelled as blue/green (use in-place, shared `wp-content`, WP-Cron off and run by timer); certbot during app creation (separate HTTPS step, DNS preflight, staging dry run, attempt counter); backups covering only DB (`persistent_paths` and excludes per type, size guard, `nice`/`ionice`).

## Implications for Roadmap

### Phase 0: Finish cleanup and confirm clean base
Old `mail-checker-api` unit, old source dir and `baktest` backups removed (owner confirmation on VPS each). No research.

### Phase 1: Safety net, seam and agent groundwork
Golden tests (vhost, unit, activate/prepare DRYRUN logs, spec round trip); `load_spec()` and `spec_upgrade`; `driver_for(spec)`; extract `static` and `process(python)`; optional zipapp build; `version` returns schema/drivers/runtimes; `app-validate`; server id captured once at chain start in JS. Gate: 114 checks plus goldens green; live app unchanged.

### Phase 2: Core deploy primitives
Transactional config helper (`flock`, `nginx -t`/`php-fpm -t` with restore, reload not restart); per-app user helper; job memory caps and heavy-job lock; port allocator; per-app locks; activation as undo-stack transaction; verify-after-reload; noninteractive apt; `shared_dirs`; `MemAvailable`/disk preflight; capability handshake; step-marker helper and durable per-app deploy record.

### Phase 3: Visible wins on existing apps
Deploy history with failures, per-deploy log, live step progress; DNS check gating SSL; env editing with "Save and apply" via safe re-activation; delete impact list. Decide env file format per runtime here.

### Phase 4: Create-app wizard shell
`app-presets` and `app-validate`; `wizard.js` as type-agnostic field renderer; type cards; review step with "will create" list; JSON as Advanced via same validate path; Vietnamese inline errors.

### Phase 5: Node API and Node worker
`node` runtime profile; `workers[]` and `schedule[]`; domain-optional apps; worker liveness; alerts for worker/timer failures; streamed artifact install.

### Phase 6: PHP-FPM pool and plain PHP — needs spike
Sury repo migration (owner confirmation); version-aware extensions; per-app pool renderer (`ondemand`); root-swap vhost with `$realpath_root`; canary loopback health check; permissions; RSS sampling. Spike: canary, shared vs per-app FPM master, opcache, RAM with three pools.

### Phase 7: Laravel preset — needs research
composer (CI artifact preferred), hooks allowlist, `storage:link`, `shared_dirs`, `migrate --force` after pre-migrate dump, `optimize` after `.env` linked, `/up` on canary, queue worker restart after swap/rollback, scheduler timer, `APP_KEY` once, backup excludes.

### Phase 8: Node SSR preset (Next.js, Nuxt) — needs spike
Artifact completeness check; CI generator updates; `EnvironmentFile`; fixed Server Actions key and `deploymentId`; nginx serves static from active release with previous-release static kept; warm-up-tolerant health; memory caps and `2 x MemoryMax` preflight; build-time vs runtime env labels. Order vs Laravel can swap if an SSR app is needed first.

### Phase 9: WordPress and plain-PHP content sites — owner decision
In-place model (shared `wp-content`, `wp-config.php`), wp-cli as app user, WP-Cron via timer, update job with snapshot first, `DISALLOW_FILE_EDIT`, backups of `wp-content` + DB. Owner must decide git-managed vs classic mutable.

### Phase 10: Multi-server hardening and UX pass
Stable `server_id`; fingerprint-confirmed add-server; host-key-change hard stop; server chip on every page and confirm dialog; agent-version banner; capability-gated presets; per-server job tray polling; owner's hard-to-use items collected from real use.

### Phase Ordering Rationale
- Safety net before refactor: activation and render code have no tests.
- Core primitives before any new runtime: shared by every type.
- Visible wins and wizard shell before new types: markers, deploy record, DNS check and field descriptors are prerequisites.
- Risk rises through runtime order: Node, PHP pool, Laravel, SSR, WordPress.

### Research Flags
- Phase 6: canary design, FPM master, permissions, opcache; RAM measurement.
- Phase 7: migration safety, backup sizing, queue stop timing.
- Phase 8: static skew across blue/green; two-release test.
- Phase 9: in-place vs release model (owner input).
- Phase 10: host-key confirmation flow; server_id migration.
- Standard patterns: Phases 0-5.

## Confidence Assessment

| Area | Confidence | Notes |
|------|------------|-------|
| Stack | MEDIUM-HIGH | Versions verified on primary endpoints 2026-12-12. Per-process memory figures LOW. |
| Features | MEDIUM | Forge read directly; CloudPanel, RunCloud, Vito, Cipi partly; Ploi marketing only; FlashPanel docs not found by researcher. |
| Architecture | MEDIUM-HIGH | Current-code description HIGH (vpsctl 0.8.2). Target design MEDIUM; [VERIFY] items need spikes. |
| Pitfalls | MEDIUM-HIGH | Opcache/symlink, Next standalone, Let's Encrypt limits, Laravel queue/scheduler cross-checked. |

**Overall:** MEDIUM-HIGH.

### Gaps to Address
- Real memory budget (measure with `MemoryCurrent` and FPM RSS).
- Shared vs per-app php-fpm master; PHP canary health check (prototype).
- Opcache `revalidate_path` default (verify with `php -i`).
- WordPress model (owner decision, blocks Phase 9).
- Next/Nuxt static skew (two-release test).
- Env file format per runtime (decide in Phase 3).
- Sury deletion timing and Ubuntu 22.04 EOSS (May 2027): plan OS upgrade H1 2027.
- Live-VPS actions (Sury migration, installs) need owner confirmation each.
- Owner UX items unspecified; collect from real use.
- No sample apps exist: one fixture per runtime as validation target.

## Sources

### Primary (HIGH)
- `vps/agent/vpsctl` 0.8.2, `.planning/PROJECT.md`
- php.net supported versions; Launchpad ondrej PPA page; packages.sury.org jammy index
- Laravel 12.x/13.x docs; Next.js standalone and self-hosting docs; Node release schedule
- npm registry, GitHub releases API, api.wordpress.org; Ubuntu release cycle
- Laravel Forge docs

### Secondary (MEDIUM)
- RunCloud, CloudPanel, Vito, Cipi docs; deployer.org; opcache symlink notes; Let's Encrypt rate limits; Nitro docs; WordPress PHP compatibility table

### Tertiary (LOW)
- Community articles on FPM sizing and Next memory; Ploi marketing pages

---
*Research completed: 2026-12-12*
*Ready for roadmap: yes*
