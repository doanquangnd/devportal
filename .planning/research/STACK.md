# Stack Research

**Domain:** Self-hosted single-VPS deploy panel (`vpsctl` agent + local dashboard): adding Laravel, Node API/worker, Node SSR (Next/Nuxt), plain PHP/WordPress runtimes on a 2 GB Ubuntu 22.04 box, nginx + systemd, no Docker
**Researched:** 2026-12-12
**Overall confidence:** MEDIUM-HIGH. Versions and package availability were verified against primary endpoints on 2026-12-12 (apt Packages index, npm registry, GitHub releases API, official docs). Memory figures are estimates (LOW) and must be measured on the real VPS.

Scope: only what is NEW for this milestone. The existing agent/dashboard/blue-green/backup/CI design is not re-researched; this file says how each new runtime plugs into it.

## Headline Findings (read these first)

1. **The `ppa:ondrej/php` PPA is frozen.** Launchpad says "This PPA is frozen and no longer receives updates" and points users to `packages.sury.org/php`. Jammy packages are still mirrored in both places today, but only `packages.sury.org` will keep moving. `job_php_install` in `vpsctl` still runs `add-apt-repository ppa:ondrej/php` and `PHP_VERSIONS` stops at 8.4. **Switch the agent to the Sury apt repo before building anything on top of it.** (HIGH: Launchpad page + apt `Packages` index for `jammy` fetched directly; jammy index has php8.0 to php8.6.)
2. **PHP 8.5 and newer have no `phpX.Y-opcache` package** (OPcache is compiled into core; the jammy index has `php8.4-opcache` but no `php8.5-opcache` / `php8.6-opcache`). `PHP_EXT_DEFAULT` contains `"opcache"`, so `apt install php8.5-opcache` would fail. Make the extension list version-aware. (HIGH, from the apt index.)
3. **Ubuntu 22.04 standard support ends May 2027** (ESM to May 2032). Sury's stated policy is that packages for a distro are deleted shortly after its end of standard support. Every runtime decision below must also work on 24.04 (system Python 3.12, nginx 1.24, glibc 2.39). Plan a VPS OS upgrade/rebuild in the first half of 2027; it is a roadmap risk, not a blocker for this milestone. (HIGH for the date; MEDIUM for the Sury deletion timing, which comes from Sury's own FAQ wording for 20.04.)
4. **Current ecosystem is newer than most blog posts:** PHP 8.6 (released 2026-11-19), Laravel 13, Node 26 LTS, Next.js 16, Nuxt 4, WordPress 7.2, WP-CLI 3.0, `actions/checkout` v7. Do not copy 2024-era snippets; versions below are verified.
5. **Blue/green doubles RAM during a deploy.** For SSR/Node apps the old and new process coexist for ~30 s, so the memory budget must be sized for `2 x MemoryMax` of the app being deployed. Add a pre-activation `MemAvailable` check.

## Recommended Stack

### Core Technologies

| Technology | Version (verified 2026-12-12) | Purpose | Why Recommended |
|------------|-------------------------------|---------|-----------------|
| PHP (FPM + CLI) from `packages.sury.org/php` | **Default 8.4** (8.4.28 in jammy index). Allowlist 8.3, 8.4, 8.5; 8.6 (8.6.0) opt-in. Drop 7.4/8.0/8.1/8.2 from the "install" allowlist for new installs. | Runtime for Laravel, WordPress, plain PHP | 8.4 security support runs to 2028-12-31 and it is supported by Laravel 12 and 13 (8.2-8.5 / 8.3-8.6) and WordPress 7.x (8.4-8.6). **One PHP version per server is the RAM-efficient default**: each version adds an FPM master (~10-20 MB) plus its own OPcache. 8.5 (security to 2029-12) is fine for Laravel-only boxes; 8.6 is three weeks old, so keep it opt-in until Laravel/WP ecosystem catches up. 8.3 stays allowed because Laravel 13's floor is 8.3. |
| Laravel (the apps the panel will host) | **13.x** (13.46.0). Also support 12.x (security to 2027-02-24). | Framework being deployed | Laravel 13: PHP 8.3-8.6, bug fixes to Q3 2027, security to 2028-03-17. Health route `/up` is built in, so use it as the blue/green health path. |
| Node.js (tarball under `/opt/node/<major>`, existing mechanism) | **Default Node 24 LTS "Krypton"** (24.24.0, EOL 2028-04-30). Also allow **26 LTS "Lithium"** (26.15.0, LTS since 2026-10-28, EOL 2029-04-30) and 22 "Jod" (22.24.0, **EOL 2027-04-30, warn in UI**). | API, worker, SSR | Official binaries need glibc >= 2.34 (jammy has 2.35: OK) and, from Node 25 onward, `libatomic` (install `libatomic1` in the Node install job). Next 16.5.1 needs Node >= 20.9; Nuxt 4.7.1 needs `^22.22.3 || ^24.15.0 || >=26`, so 24 and 26 satisfy both. 24 is the boring choice today; 26 is six weeks into LTS. |
| systemd units (no PM2, no Supervisor) | systemd 249 on jammy | Process supervision for Node apps, Laravel queue workers, scheduler timers | Already the panel's model (template unit per release, slice per app, `MemoryMax`). Supports everything needed on 249: `MemoryHigh`, `ProtectSystem=strict`, `ReadWritePaths`, `Restart=`, timers. |
| nginx (distro 1.18 on jammy) | existing | Static assets, reverse proxy for Node, FastCGI for PHP | Already managed. Needs a PHP vhost template (`$realpath_root`, see Architecture-relevant patterns) and an SSR vhost template (static asset locations + proxy). Do not rely on `http2 on;` syntax (needs nginx >= 1.25.1). |
| MySQL 8 / PostgreSQL / Redis (existing installers) | existing | App databases, cache, queue | Laravel and WordPress work with the existing MySQL 8.0 tuned for 2 GB. Redis (64 MB cap) is optional: use it for Laravel cache/queue only if the app asks; `database` queue driver is a valid zero-extra-RAM default. |

### Tooling Installed on the VPS

| Tool | Version | Purpose | Install method / notes |
|------|---------|---------|------------------------|
| Sury apt repo | deb822 source, `https://packages.sury.org/php/`, suite = `jammy` | PHP packages | Install `debsuryorg-archive-keyring.deb` (keyring at `/usr/share/keyrings/debsuryorg-archive-keyring.gpg`) and write `/etc/apt/sources.list.d/php.sources`, `Signed-By` that keyring. This is exactly what the official `README.txt` script does. Detect an existing `ondrej-*php*` PPA file and **migrate it** (disable PPA file, add Sury source). Requires owner confirmation on the live VPS (project rule: VPS changes other than redeploying `vpsctl` need confirmation). |
| Composer | **2.11.4** (2.2.x LTS exists only for PHP < 7.2.5; irrelevant) | `composer install` on the VPS (fallback path) and for plain-PHP apps | Not packaged in the Sury jammy index. Install the phar to `/usr/local/bin/composer` from `getcomposer.org/download/<ver>/composer.phar`, verify SHA-256, pin the version in `vpsctl`. Run it only as the app user, never root, with `COMPOSER_ALLOW_SUPERUSER` unset. Wrap in `systemd-run` with `MemoryMax=512M`, `Nice=10`. Needs `unzip` + `git` packages. |
| WP-CLI | **3.0.1** (2026-12-01). Fallback pin: 2.12.0. | WordPress ops (core/plugin update, `search-replace`, `cron event run`, `db export`) | Install the phar to `/usr/local/bin/wp`, verify against the published `wp-cli-3.0.1.phar.sha512`. 3.0.0 shipped the same day with an autoloader-precedence regression fixed in 3.0.1; it is only 11 days old, so pin exactly and keep the 2.12.0 phar as a documented fallback. PHP floor is 7.2.24, so no concern. **Always invoke as `runuser -u <appuser> -- /usr/bin/php8.4 /usr/local/bin/wp --path=...`, never `--allow-root`, and never bare `php`** (see pitfall on `update-alternatives`). |
| `libatomic1` | distro | Node >= 25 official binaries | Add to the Node install job. |
| `php-fpm` config test | `php-fpm8.4 -t` | Validate pool files before reload | Same discipline as `nginx -t`: never `systemctl reload php8.4-fpm` before the test passes. |

### Build-side (GitHub Actions, not the VPS)

| Action / tool | Version | Purpose | Notes |
|---------------|---------|---------|-------|
| `actions/checkout` | **v7** (v7.0.1) | Checkout | The generator in `vps/dashboard/lib/ci.php` still emits `@v4`; `CONCERNS.md` planned `@v5`, but v7 is current. Move to v7 directly. |
| `actions/setup-node` | **v7** (v7.2.0) | Node toolchain for SSR/frontend builds | Generator currently pins `node-version: 22`; switch default to 24. |
| `shivammathur/setup-php` | 2.40.0 (use the `v2` major tag) | PHP + Composer in CI for Laravel/PHP artifacts | Match the PHP minor to the server's. |
| `actions/upload-artifact` | v7 | Only if a workflow needs to hand artifacts between jobs | The existing flow uploads the tarball straight to the VPS via the restricted SSH key. |
| `pnpm/action-setup` | v6 | pnpm projects | pnpm is 12.x; keep `corepack` as the default as in `build-local.sh`. |

### Supporting Libraries (app side, listed so the wizard can offer them; the panel itself adds none)

| Library | Version | Purpose | When to Use |
|---------|---------|---------|-------------|
| Next.js | 16.5.1 | SSR React apps | `output: 'standalone'` is the only supported shape (see Next section). |
| Nuxt / Nitro | Nuxt 4.7.1 (`nitropack` 2.14.0) | SSR Vue apps | Default `node-server` preset: `.output/server/index.mjs`. Do NOT use the `node_cluster` preset on 1 vCPU. |
| sharp | 0.35.x | Next image optimisation (installed by Next) | Set `MALLOC_ARENA_MAX=2` for the Next process, per the Next self-hosting note about glibc memory use. |
| BullMQ | 6.7.x | Node queue worker | Needs Redis (already installable, 64 MB cap). For apps with Postgres, `pg-boss` avoids Redis; not researched further, keep the worker runtime library-agnostic. |
| `laravel/horizon` | n/a | Queue dashboard | **Not recommended** here (see What NOT to Use). |

### Development Tools

| Tool | Purpose | Notes |
|------|---------|-------|
| `php vps/dashboard/tests/unit.php` (existing) | Dry-run `vpsctl` | Add cases for the new app kinds, FPM pool rendering, PHP-version-aware extension lists and Sury source file detection. |
| Small sample apps (one per runtime) | Validation | `PROJECT.md` says no real Laravel/Node/WordPress app exists yet. Create tiny fixtures: `laravel new` (13.x) with `/up`, a 20-line Node HTTP server, a Node worker that logs a heartbeat, `create-next-app` standalone, `nuxi init`, and a stock WordPress. |

## Runtime-by-Runtime Recipe

### 1. Laravel (php-fpm pool per app, queue worker, scheduler)

**Layout** (extends `/srv/apps/<app>/{repo.git,releases,shared,current}`):

- `shared/.env`, `shared/storage/{app,framework,logs}` (persistent), `shared/storage/app/public`.
- Each release: `.env -> shared/.env`, `storage -> shared/storage`, `bootstrap/cache` is **per-release and writable** (never shared; cached config/routes bake release-specific state).
- `public/storage` symlink: create it manually pointing at `shared/storage/app/public` rather than relying on `artisan storage:link`, so it does not point inside a release.

**PHP-FPM pool per app** (one master per PHP version, many pools): file `/etc/php/8.4/fpm/pool.d/<app>.conf`:
- `user`/`group` = app user, `listen = /run/php/<app>.sock`, `listen.owner = www-data`, `listen.group = www-data`, `listen.mode = 0660`
- `pm = ondemand`, `pm.max_children = 3` (small app) to `5`, `pm.process_idle_timeout = 10s`, `pm.max_requests = 500`
- `php_admin_value[memory_limit] = 128M` (Laravel) / `256M` (WordPress); per-pool `sys_temp_dir`, `upload_tmp_dir`, `session.save_path` under `/srv/apps/<app>/shared/tmp`
- `php_admin_value[open_basedir] = /srv/apps/<app>/:/usr/share/php:/tmp-per-app` (must cover the **resolved** release path under `releases/`, not only `current`)
- Remove the stock `[www]` pool from the version once a real app pool exists (it holds a socket and config for nothing); the existing `zz-vpsportal.conf` tweak of `[www]` can stay for legacy but must not be the model for per-app pools.
- Validate with `php-fpm<ver> -t`, then **reload** (graceful), never restart. A reload affects all pools of that PHP version; acceptable because reload is non-disruptive, but it is a reason to keep one version per server.

**Nginx vhost for Laravel** (from the official Laravel 13 deployment doc, adapted):
`root <app>/current/public;` `location ~ ^/index\.php(/|$)` with `fastcgi_pass unix:/run/php/<app>.sock;` and:
```
fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;
fastcgi_param DOCUMENT_ROOT $realpath_root;
```
`$realpath_root` makes PHP see `releases/<id>/public/index.php`, so OPcache keys are new for every release and **no FPM reload is needed after the symlink flip** (this is Deployer's documented technique; Forge says the same). Old-release entries age out via `opcache.max_accelerated_files` / `opcache.memory_consumption=64`, so keep `keep` (releases kept) small, 3 is fine. Also keep `location ~ \.php$ { return 404; }` and `location ~ /\.(?!well-known).* { deny all; }` from the official block.

**Zero-downtime release switch (fits the existing two-port machinery):** PHP has no per-release process, so the "candidate" is an nginx listener. In the activation job: render a temporary `server { listen 127.0.0.1:<free port of the app's pair>; root <new release>/public; ... same fastcgi block }`, `nginx -t`, reload, health-check `GET /up` (Laravel 13 built-in, expect 200) on that port through the real FPM pool, then flip `current` atomically (`ln -sfn rel current.tmp && mv -T current.tmp current`), remove the candidate listener, reload nginx. Reuses the pair of ports already allocated per app and the existing rollback logic.

**Deploy steps in `job_app_prepare` for kind `laravel`** (all as the app user via the existing `as_user`):
1. Artifact: **CI builds `vendor/` and frontend assets** (`composer install --no-dev --prefer-dist --optimize-autoloader`, `npm ci && npm run build`) and uploads the tarball through the existing `app-upload` path. Rationale: same as the Python/static decision (builds exhaust 2 GB; Vite builds in particular). VPS-side `composer install` stays as the fallback for repo-only deploys, run under `systemd-run` with `MemoryMax=512M`, `Nice=10`, `CPUWeight=20` so a live site is not starved on 1 vCPU.
2. Link `.env` and `storage`; `php8.4 artisan optimize` (caches config, events, routes, views). **`config:cache` bakes `.env`**, so an `.env` edit in the dashboard must trigger `artisan config:cache` + worker restart.
3. `php artisan migrate --force` **before** the flip (the release candidate and the still-live old release share the DB). Take an automatic pre-migrate DB backup when `migrate:status --pending` is non-empty, reusing the existing backup code (the restore flow already makes a `-pre` snapshot).
4. Health-check candidate, flip, restart workers (below), prune old releases.

**Queue worker** = one systemd service per app, **not** Supervisor:
```
ExecStart=/usr/bin/php8.4 artisan queue:work --sleep=3 --tries=3 --max-time=3600 --memory=128
WorkingDirectory=/srv/apps/<app>/current
User=<appuser>  Slice=app-<app>.slice  MemoryMax=192M  Restart=always  RestartSec=5
KillSignal=SIGTERM  TimeoutStopSec=<longest job + margin, default 120>
```
`--max-time=3600` recycles the process hourly (Laravel's own Supervisor example uses the same flag); `--memory` defaults to 128 MB; `--timeout` default 60 s must stay several seconds below the connection's `retry_after`, otherwise jobs run twice (official queue docs). After each deploy: `systemctl restart app-<app>-queue.service` (graceful: SIGTERM lets the current job finish). Prefer this over `artisan queue:restart` because the latter depends on the cache driver being correct; Laravel 13 also documents `php artisan reload` for long-running services, usable as a secondary signal but not needed. Make the worker optional per app (checkbox), and let it be `database` or `redis` driver.

**Scheduler** = systemd timer + oneshot service (not a permanent `schedule:work` process and not user crontab):
```
app-<app>-schedule.timer:   OnCalendar=*-*-* *:*:00   AccuracySec=1s   Persistent=false
app-<app>-schedule.service: Type=oneshot  ExecStart=/usr/bin/php8.4 artisan schedule:run  Nice=10  MemoryMax=256M
```
`AccuracySec=1s` is essential: the systemd default (1 min) lets the timer drift inside the minute. A oneshot never overlaps itself; Laravel's `withoutOverlapping()` handles task-level overlap. Idle cost = 0 MB between ticks (vs ~40-60 MB for a resident `schedule:work`).

**Do not use:** Octane/FrankenPHP/RoadRunner (resident app workers, ~100 MB+ each, break the symlink-flip model; Forge's own docs say not to combine Octane with this style of zero-downtime deploys), Horizon (needs Redis + resident supervisor, no benefit for 1-2 queues), `queue:listen` (reboots the framework per job).

### 2. Plain PHP / WordPress

- Same FPM pool recipe (`pm=ondemand`, `max_children` 3-4, `memory_limit=256M`, `max_requests=500`). WordPress workers are heavier than Laravel's (typically 50-100 MB with plugins; LOW confidence, measure).
- **WordPress is stateful in place; do not give it blue/green releases.** Plugins/themes/uploads/updates mutate the docroot. Model it as: docroot = a persistent directory (treat the whole docroot as `shared`, so the existing backup code picks up files + DB), git is optional and only for custom theme/plugin repos. Updates run as a **job**: pre-update DB export + files snapshot (existing backup), then `wp core update`, `wp plugin update --all`, `wp core update-db` as the app user, then a health check of `/` (non-5xx) with documented manual restore if it fails.
- `wp-config.php` outside the docroot is allowed by WP; keep DB credentials generated by the existing per-app DB provisioning and write-only (the tooling never reads `.env`/`wp-config.php` secrets back).
- Disable WP-Cron's per-request trigger (`define('DISABLE_WP_CRON', true)`) and run `wp cron event run --due-now` from a **systemd timer every 5 minutes** (same timer pattern as the Laravel scheduler). This keeps FPM workers off the hot path.
- Nginx: only `index.php` and real WP entry scripts reach FPM (`location ~ \.php$` with `try_files $uri =404` plus `$realpath_root`), deny `uploads/*.php`, `wp-config.php`, dotfiles. Optional: `fastcgi_cache` micro-caching (1-60 s) for anonymous traffic, which is cheaper on RAM than any page-cache plugin running inside PHP.
- WordPress 7.2 is current, supports PHP 8.4/8.5/8.6; the WordPress "serve-happy" API recommends PHP 8.3 as the minimum comfortable version (minimum accepted 7.4). Default 8.4 is safe.
- Plain PHP (no framework): the same pool + vhost with `root` = repo `public` or repo root; composer optional (`composer install --no-dev` as app user).

### 3. Node API (HTTP) and Node worker (no HTTP)

Reuse the existing Python-app machinery: `app-<name>@<release>.service` template unit, two ports, health check, `/opt/node/<major>` binaries.

**API unit:**
```
ExecStart=/opt/node/24/bin/node --max-old-space-size=<~75% of MemoryMax in MB> <entry>
Environment=NODE_ENV=production PORT=${PORT} HOST=127.0.0.1 MALLOC_ARENA_MAX=2
MemoryHigh=<~85% of MemoryMax>  MemoryMax=256M  Restart=on-failure  TimeoutStopSec=30
```
Bind to `127.0.0.1` only. App must handle SIGTERM (close server, drain). `MemoryHigh` gives a soft throttle before the hard `MemoryMax` OOM kill.

**Node worker (no port, no vhost):**
- New app kind `node-worker`: same release layout and unit template, but **no port pair, no nginx vhost, no HTTP health check**.
- "Healthy" = `ActiveState=active` and `NRestarts` unchanged after a settle window (e.g. 15 s) plus an optional `health_cmd` (exit 0) defined by the app. Node has no native `sd_notify`; do not add an npm dependency for it (`Type=simple` is fine).
- Deploy semantics must be an explicit per-app choice because overlap is unsafe for singleton consumers: default **stop-then-start** (SIGTERM, `TimeoutStopSec` generous, then start new, verify stable, roll back to previous release if not) vs opt-in **overlap** (start new, verify, then stop old; right for idempotent queue consumers).
- Per-app Node major: store `node: "24"` in the spec and use `/opt/node/24/bin/node` in `ExecStart` (the existing symlink-per-major scheme). Patch upgrades then apply at the next restart; record the resolved full version in the release state for rollback transparency.

### 4. Node SSR (Next.js, Nuxt)

**Always build in CI** (or locally with the existing `build-local.sh`); `next build` and `nuxt build` can exceed the whole 2 GB, so the VPS only unpacks and runs.

**Next.js 16 (`output: 'standalone'`):**
- CI step after build: `cp -r public .next/standalone/ && cp -r .next/static .next/standalone/.next/` (standalone does not include them), tar `.next/standalone` as the release.
- Run: `node server.js` with `PORT=${PORT}` and `HOSTNAME=127.0.0.1`, working dir = the standalone dir. Standalone copies `.env`/`.env.production` as defaults; keep secrets out of those and provide them through the unit's `EnvironmentFile` from `shared/`.
- Next docs recommend a reverse proxy (nginx) in front: matches the panel.
- **Blue/green gotchas (official self-hosting guide):** (a) the same `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` must be present at build time for every release, otherwise Server Actions fail during the overlap or across releases ("Failed to find Server Action"); generate once per app and keep it in `build.env_files`/CI secrets; (b) set `deploymentId` (use the git SHA) so Next detects version skew and forces a hard navigation; (c) the ISR/data cache is on local disk per instance: it is per-release in this layout, so it starts cold on every deploy, which is acceptable at this scale (do not build a Redis cache handler for a personal lab).
- **Static assets:** serve `/_next/static/` and `public/` directly from nginx out of the active release with `expires 1y; immutable` (offloads Node). To survive version skew for clients holding old HTML, hard-link the previous release's static files into the new release at prepare time (`cp -aln <prev>/.next/static/. <new>/.next/static/`, no overwrite), so both generations of hashed chunks exist. This costs almost no disk.
- Image optimisation (`sharp`) is the memory-hungry part on glibc; set `MALLOC_ARENA_MAX=2` and consider `images.unoptimized` for small sites.
- Memory: budget `MemoryMax=512M`, `NODE_OPTIONS=--max-old-space-size=384` (idle RSS for real apps is anecdotally ~100-250 MB; startup preloads every page's JS, `experimental.preloadEntriesOnStart: false` trades a bit of latency for lower baseline).

**Nuxt 4 (Nitro `node-server`, the default production preset):**
- Output `.output/` is self-contained; run `node .output/server/index.mjs` with `NITRO_PORT`/`PORT` and `NITRO_HOST=127.0.0.1`.
- Graceful shutdown is built in: `NITRO_SHUTDOWN_SIGNALS` default `SIGINT SIGTERM`, `NITRO_SHUTDOWN_TIMEOUT` default 30000 ms: align with `TimeoutStopSec=35`.
- Static assets are in `.output/public` (`/_nuxt/` hashed): same nginx static location and hard-link-merge trick as Next.
- Alternative `NITRO_UNIX_SOCKET`: tempting (no ports) but it breaks the shared health-check/port-pair machinery; stay with TCP on 127.0.0.1.
- Memory: `MemoryMax=320M`, `--max-old-space-size=256`.

**Health path for SSR:** a cheap route (`/api/health` or `/`) that does not touch the DB; the spec already has `health`.

## Memory Budget on a 2 GB / 1 vCPU / 1.5 GB-swap Host

All per-process numbers are estimates (LOW to MEDIUM); validate with `systemctl show -p MemoryCurrent` (the agent's collector already samples `MemoryCurrent`).

| Component | Idle | Typical active | Hard cap to configure |
|-----------|------|----------------|-----------------------|
| OS, systemd, sshd, vpsctl timers | ~150-200 MB | | n/a |
| nginx | 10-25 MB | | n/a |
| MySQL 8 (existing 2 GB tuning) | 250-350 MB | | existing config |
| Redis (optional) | 5-30 MB | | `maxmemory 64mb` (existing) |
| PHP-FPM master (one version) + OPcache | 15-25 MB | +20-40 MB touched OPcache | `opcache.memory_consumption=64` (existing tune) |
| Laravel pool workers | 0 (ondemand) | 35-70 MB each | `pm.max_children` 3-5, `memory_limit` 128M |
| Laravel queue worker | 45-80 MB | up to 128 MB | `--memory=128`, `MemoryMax=192M` |
| Laravel scheduler tick | 0 between ticks | 40-60 MB for under 1 s | `MemoryMax=256M` |
| WordPress pool workers | 0 | 50-100 MB each | `pm.max_children` 3-4, `memory_limit` 256M |
| Node API | 40-90 MB | to 150 MB | `MemoryMax=256M`, heap 192 |
| Node worker | 40-90 MB | to 150 MB | `MemoryMax=256M`, heap 192 |
| Next.js standalone | 100-250 MB | 250-400 MB | `MemoryMax=512M`, heap 384 |
| Nuxt Nitro | 60-150 MB | 150-250 MB | `MemoryMax=320M`, heap 256 |
| composer install / npm ci (fallback on VPS) | | 150-400 MB for 30-90 s | `systemd-run` with `MemoryMax=512M`, `Nice=10` |

Rules of thumb to encode in the wizard/preflight:
- Plan for roughly **one SSR app + one or two light apps** alongside MySQL on this box; a second SSR app needs a bigger VPS.
- **Blue/green peak = 2 x MemoryMax of the app being deployed** for ~30 s. Preflight: refuse (or require "stop old first" mode) if `MemAvailable < new MemoryMax x 1.2 + 150 MB`. Swap at `vm.swappiness=10` is a safety net, not a plan.
- PHP-FPM pool sizing formula (from multiple sources): `max_children = (RAM reserved for this pool) / P95 worker RSS`, not the average. Start low (3), measure with `ps -ylC php-fpm8.4 --sort:rss`, raise only with evidence.

## Alternatives Considered

| Recommended | Alternative | When to Use Alternative |
|-------------|-------------|-------------------------|
| `packages.sury.org/php` apt repo | `ppa:ondrej/php` | Never for new installs: the PPA is frozen. Keep existing PPA file working only until the migration job runs. |
| Ubuntu stock PHP 8.1 (jammy) | Sury PHP | Only if the panel were to refuse to depend on a third-party repo; but Laravel 13 needs 8.3+, so stock PHP cannot run current Laravel. |
| One PHP version, shared FPM master, pool per app | One FPM master per app (own systemd unit, own slice, `MemoryMax`) | If per-app memory caps and independent reloads matter more than ~10-20 MB per extra master. Revisit only if a noisy WordPress site must be hard-capped. |
| systemd service for queue workers | Supervisor / Horizon | Supervisor only if migrating an app that ships Supervisor config and the owner already has it (the inventory already knows about supervisor units: adopt-and-leave). Horizon only if the app needs its dashboard and Redis. |
| systemd timer for Laravel scheduler | `* * * * *` cron for the app user | Acceptable fallback, but timers give per-app status, journald logs, `MemoryMax`, and show up in the panel's unit inventory. |
| systemd for Node | PM2 7.1.4 | Only if an app already depends on PM2 ecosystem files; adopt, don't create. |
| CI-built artifact (vendor/assets/standalone) | Build on VPS | Composer-only Laravel apps with no frontend build may use VPS `composer install` (fallback path above). Never run `next build`/`nuxt build`/`vite build` on the VPS. |
| `nginx` + `$realpath_root` for PHP release switching | `systemctl reload php-fpm` after each flip | Keep the reload only if an app sets `opcache.validate_timestamps=0` with a non-realpath docroot; with `$realpath_root` it is unnecessary and Deployer notes reloads can still drop requests. |
| Node 24 LTS default | Node 26 LTS / Node 22 | 26 for new apps that want the longest support (to 2029-04); 22 only for legacy apps (EOL 2027-04-30). |
| WP-CLI 3.0.1 | WP-CLI 2.12.0 | If 3.0.x shows regressions with a host's installed `~/.wp-cli/packages` (the 3.0.0 regression was exactly there). |

## What NOT to Use

| Avoid | Why | Use Instead |
|-------|-----|-------------|
| `add-apt-repository ppa:ondrej/php` | PPA is frozen; apt already warns that its label changed ("moving to packages.sury.org"); `--allow-releaseinfo-change-label` only hides the warning | `packages.sury.org/php` with the Sury keyring (migrate existing hosts after owner confirmation) |
| `phpX.Y-opcache` package on 8.5+ | Package does not exist for 8.5 and 8.6 | Version-aware extension list: add `opcache` only for <= 8.4 |
| Bare `php` in scripts/units/WP-CLI | Sury's packages register `update-alternatives` for `php`; installing a newer version can silently change what `php` means | Always call the versioned binary (`/usr/bin/php8.4`) |
| PM2 | Second supervisor, resident daemon (~50-60 MB), cluster mode pointless on 1 vCPU, duplicates systemd restart/limits/logging | systemd units |
| Supervisor (new installs) | Another daemon and config format when the panel is already built on systemd | systemd services/timers |
| Laravel Octane / FrankenPHP / Swoole | Resident app memory per worker, restarts needed on every deploy, conflicts with symlink-flip zero-downtime, too heavy for 2 GB | php-fpm ondemand pools |
| Laravel Horizon | Requires Redis and a resident supervisor process for little benefit at this scale | `queue:work` under systemd |
| `queue:listen` | Reboots the framework for each job | `queue:work --max-time` + restart on deploy |
| `php artisan serve` / `next start` in dev mode / `nuxt dev` in production | Not production servers | php-fpm; `node server.js` standalone; `.output/server/index.mjs` |
| Next.js `node_cluster`-style multi-process or Nitro `node_cluster` preset | 1 vCPU; multiplies RSS | One process per release |
| `composer install`/`npm ci`/`next build` on the VPS for normal deploys | Spikes of 150 MB to >1 GB on a 2 GB host serving live traffic | CI builds artifact |
| Running `wp` / `composer` / `artisan` as root, `--allow-root` | Root-owned files in app dirs break php-fpm writes and widen blast radius | `runuser -u <appuser>` via `as_user` |
| Sharing `bootstrap/cache` or `public/` across releases | Cached config/routes bake release paths | Per-release `bootstrap/cache`; share only `.env` and `storage` |
| `systemctl restart php8.4-fpm` | Drops in-flight requests for every app on that version | `-t` then `reload` |
| Docker / Kubernetes / Coolify-style platforms | Explicit project exclusion; RAM overhead | n/a |
| A Redis `cacheHandler` for Next on a single server | Extra moving part for a problem that only exists with multiple instances | Local disk cache per release |
| Next `deploymentId`-less blue/green with random per-build Server Action keys | Breaks Server Actions across overlap | Fixed `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` + `deploymentId` |

## Stack Patterns by Variant

**If the app is Laravel with a frontend build (Vite):**
- CI: `shivammathur/setup-php` + `setup-node` v7, composer `--no-dev -o`, `npm ci && npm run build`, tar everything except `.git`, `node_modules`, `tests`.
- Because the VPS must never need Node for Laravel at runtime.

**If the app is Laravel API only (no frontend):**
- Allow the VPS-side `composer install` fallback; skip the CI artifact. Because the build is light and it removes a CI dependency.

**If an app needs a queue and the VPS already has Redis installed:**
- Use `QUEUE_CONNECTION=redis` only if the app wants it; otherwise `database` queue: zero extra RAM and the DB is already backed up with the app.

**If a WordPress site grows beyond ~3 concurrent PHP workers or needs per-site caps:**
- Move that site to its own FPM master (own unit and slice) before buying RAM.

**If an SSR deploy cannot fit `2 x MemoryMax` in `MemAvailable`:**
- Offer "stop old then start new" mode (brief outage, explicit and logged), never silently proceed.

## Multi-server (2-3 machines from one local dashboard)

No new technology. Keep the existing server list + SSH `ControlMaster` transport. Recommendations:
- **Capability handshake:** `vpsctl version`/`capabilities` per server; the dashboard hides or disables a runtime (e.g. `laravel`, `node-worker`) when the server's agent is older. Agents will drift across machines because the owner may not redeploy all of them at once.
- **Per-server runtime config, not global:** PHP default version, Node majors, installed capabilities are all per server; the wizard must read them from `status`/`inventory`.
- **Parallel reads:** fan out `status` to the 2-3 servers with concurrent `proc_open` ssh calls and per-server timeouts (the cache fallback already exists); no queue, no daemon.
- **Do not add:** Ansible, a central DB, phpseclib backend, an agent daemon with a listening port, or a fleet overview (explicitly out of scope).
- Host-key trust: switch first-connect from `accept-new` to an explicit fingerprint confirmation when adding a server (already a recorded concern).

## Version Compatibility

| Package A | Compatible With | Notes |
|-----------|-----------------|-------|
| Laravel 13.x | PHP 8.3-8.6 | PHP 8.3 is the floor; extensions: ctype, curl, dom, fileinfo, filter, hash, mbstring, openssl, pcre, pdo, session, tokenizer, xml. |
| Laravel 12.x | PHP 8.2-8.5 | Security fixes end 2027-02-24: allow but warn. |
| WordPress 7.2 | PHP 8.4, 8.5, 8.6 | 7.0/7.1 support 8.4 and 8.5 but not 8.6. |
| WP-CLI 3.0.1 | PHP >= 7.2.24 (also 8.x), WP 7.x | Pin exact; fallback 2.12.0. |
| Composer 2.11.4 | PHP >= 7.2.5 | Release notes include security fixes; stay on 2.11.x. |
| Next.js 16.5.1 | Node >= 20.9 | Prefer 24/26. Standalone needs manual copy of `public` and `.next/static`. |
| Nuxt 4.7.1 | Node `^22.22.3 \|\| ^24.15.0 \|\| >=26` | Node 24.24.0 and 26.15.0 both satisfy. Nitro (`nitropack` 2.14.0) accepts `^20.19.0 \|\| >=22.12.0`. |
| Node 24 / 26 official binaries | glibc >= 2.34, libstdc++ >= 6.0.29, `libatomic` for >= 25 | Jammy glibc 2.35: OK. Ubuntu 24.04 also OK. |
| Sury `php8.5+` | no `-opcache` package | OPcache built into core from 8.5. |
| systemd 249 (jammy) | `MemoryHigh`, `ProtectSystem=strict`, timers with `AccuracySec` | All directives above exist on 249. |
| Python 3.10 (jammy) vs 3.12 (noble) | `vpsctl` | Pre-check `vpsctl` for removed modules before the OS upgrade (3.12 removed `distutils`, `imp`, `asyncore`/`asynchat`); `vpsctl` is stdlib-only so risk is low but unverified. |

## Installation

```bash
# On the VPS, done by vpsctl jobs (shown for the planner; never run by hand on the live VPS without owner confirmation)

# 1. Sury repo (replaces ppa:ondrej/php)
curl -fsSLo /tmp/debsuryorg-archive-keyring.deb https://packages.sury.org/debsuryorg-archive-keyring.deb
dpkg -i /tmp/debsuryorg-archive-keyring.deb
# /etc/apt/sources.list.d/php.sources (deb822): Types: deb / URIs: https://packages.sury.org/php/ /
#   Suites: jammy / Components: main / Signed-By: /usr/share/keyrings/debsuryorg-archive-keyring.gpg
apt-get update

# 2. PHP (opcache only for <= 8.4)
apt-get install php8.4-fpm php8.4-cli php8.4-common php8.4-{mbstring,xml,curl,zip,mysql,pgsql,sqlite3,gd,intl,bcmath,opcache,redis,readline}

# 3. Tools
install -m 0755 composer.phar /usr/local/bin/composer      # 2.11.4, SHA-256 verified
install -m 0755 wp-cli-3.0.1.phar /usr/local/bin/wp        # sha512 verified against published file
apt-get install unzip git libatomic1

# 4. Node (existing job): /opt/node/24 -> 24.24.0, /opt/node/26 -> 26.15.0 (SHASUMS256 verified)
```

CI (generated workflow, additions): `actions/checkout@v7`, `actions/setup-node@v7` (node 24), `shivammathur/setup-php@v2` (php 8.4, tools: composer:v2).

## Roadmap-Relevant Ordering Hints

1. **Agent groundwork first:** Sury repo migration + version-aware extension list + versioned-binary rule + `libatomic1` + capabilities handshake. Everything else depends on it and it touches the live VPS (needs owner confirmation).
2. **Node API + Node worker next:** smallest delta from the existing Python model (same unit template and port pair); worker adds the "no port" kind and the stability-window health check.
3. **PHP pool + vhost machinery, then Laravel:** build the FPM pool renderer and the candidate-listener health check once; Laravel adds shared `.env`/`storage`, migrate-before-flip, queue unit, scheduler timer.
4. **WordPress/plain PHP:** reuses pool machinery; adds the in-place update job, WP-Cron timer, WP-CLI wrapper.
5. **Node SSR last:** most RAM-sensitive and most gotchas (static merge, encryption key, deploymentId, 2x memory preflight).
6. **Wizard** per kind lands incrementally with each runtime, not at the end.

## Sources

- php.net supported versions (fetched 2026-12-12) — PHP branch support dates; 8.6 released 2026-11-19 — HIGH
- Launchpad `~ondrej/+archive/ubuntu/php` — "This PPA is frozen and no longer receives updates", jammy/noble migration pointer — HIGH
- `https://packages.sury.org/php/dists/jammy/main/binary-amd64/Packages.gz` (parsed locally) — jammy has php8.0-8.6 FPM (8.4.28, 8.5.13, 8.6.0), extensions list, no `php8.5-opcache`, no `composer` package — HIGH
- `https://packages.sury.org/php/README.txt` — official repo setup (keyring + deb822) — HIGH
- Nextcloud help forum thread (2026-07) on the PPA label change and migration; deb.sury.org FAQ issue on EOL package deletion policy — MEDIUM
- ubuntu.com release cycle — 22.04 standard support to May 2027, ESM to May 2032 — HIGH
- nodejs.org previous-releases and `nodejs/Release` `schedule.json` — v22/v24/v26 dates and versions — HIGH; Node `BUILDING.md` — glibc >= 2.34, libatomic from Node 25 — MEDIUM
- laravel.com/docs 13.x deployment, queues, release notes — requirements, nginx block, `optimize`, `/up`, queue flags, support table — HIGH (official; some sections read via summarizer)
- npm registry (`next` 16.5.1, `nuxt` 4.7.1, `nitropack` 2.14.0, `pm2` 7.1.4, `sharp` 0.35.6, `bullmq` 6.7.13), GitHub releases API (`composer` 2.11.4, `wp-cli` 3.0.1/3.0.0/2.12.0, `laravel/framework` 13.46.0, `actions/checkout` v7.0.1, `actions/setup-node` v7.2.0, `shivammathur/setup-php` 2.40.0), `api.wordpress.org` (WP 7.2; serve-happy recommends 8.3) — HIGH (primary endpoints, queried 2026-12-12)
- nextjs.org docs: self-hosting guide (updated 2026-12-03), `output` / standalone, memory-usage — Server Actions key, `deploymentId`, caching, streaming, sharp memory — HIGH
- nitro.build Node runtime docs — `.output/server/index.mjs`, env vars, graceful shutdown settings — MEDIUM (summarizer)
- make.wordpress.org PHP compatibility table — WP 7.2 supports 8.4-8.6 — MEDIUM
- deployer.org "avoid php-fpm reloading" — `$realpath_root` + `DOCUMENT_ROOT` technique — HIGH; Forge docs (via search) — no reload needed with new directories — MEDIUM
- Community articles on PHP-FPM `max_children` math and Next.js idle memory — LOW (estimates only; measure on the real VPS)

## Confidence Summary

| Area | Confidence | Basis |
|------|------------|-------|
| Versions (PHP, Node, Laravel, Next, Nuxt, Composer, WP-CLI, Actions) | HIGH | Primary endpoints queried 2026-12-12 |
| Sury replacing the PPA, missing `opcache` package on 8.5+ | HIGH | Launchpad page + parsed apt index |
| Ubuntu 22.04 EOSS May 2027 and its effect on Sury packages | HIGH (date) / MEDIUM (deletion timing) | Canonical page; Sury FAQ wording for earlier release |
| PHP-FPM pool, `$realpath_root`, queue/scheduler systemd recipes | MEDIUM-HIGH | Official Laravel/Deployer docs; systemd behavior from knowledge, to be proven with sample apps |
| Next/Nuxt blue/green specifics (static merge, keys) | MEDIUM | Official docs for keys/`deploymentId`; static-merge trick is my recommendation, not documented |
| Per-process memory numbers | LOW | Community anecdotes; must be measured |
| WP-CLI 3.0.x stability | MEDIUM-LOW | Released 2026-12-01 with an immediate hotfix; pin and keep 2.12.0 fallback |

---
*Stack research for: new app runtimes (Laravel, Node API/worker/SSR, PHP/WordPress) in a 2 GB single-VPS deploy panel*
*Researched: 2026-12-12*
