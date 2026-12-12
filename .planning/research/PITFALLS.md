# Pitfalls Research

**Domain:** Adding Laravel, Node API/worker, Node SSR (Next/Nuxt) and PHP/WordPress hosting, a create-app wizard and solid multi-server support to a self-built deploy panel (PHP dashboard + SSH + root Python agent `vpsctl`) on a 2GB / 1 vCPU Ubuntu 22.04 VPS (nginx + systemd, no Docker) that also runs a live production site.
**Researched:** 2026-12-12
**Confidence:** MEDIUM-HIGH (opcache/symlink, Next standalone, Let's Encrypt limits and Laravel queue/scheduler behaviour were cross-checked against current docs/community sources; sizing numbers and Ubuntu-specific behaviour come from established practice and should be measured on the real VPS in the first phase that touches them)

Legend: **[V]** = verified against an external source this session, **[E]** = established practice / domain experience, measure before relying on the exact number.

Phase names used below (the roadmap may rename them, keep the mapping):
- **P-Core** shared deploy primitives (per-app Linux user, nginx/php-fpm transactional write, global lock, port registry, preflight checks, validation library)
- **P-Node** Node API/worker, **P-SSR** Next/Nuxt, **P-Laravel**, **P-PHP** plain PHP + WordPress
- **P-Wizard** create-app wizard + spec schema, **P-Multi** multi-server hardening, **P-UX** UX pass/cleanup

---

## Critical Pitfalls

### Pitfall 1: Build/install steps exhaust 2GB RAM and the OOM killer picks the live site or MySQL

**What goes wrong:**
`composer install`, `npm ci`, `next build`, `nuxt build`, `wp plugin update`, or a `php artisan` command with CLI `memory_limit=-1` runs on the VPS. Memory spikes to 1GB+, swap (1.5GB, on a 1 vCPU box) thrashes, and the kernel OOM killer kills the largest process, usually MySQL or the live Python site, not the build.

**Why it happens:**
The existing design already says "GitHub Actions builds, VPS only activates", but each new app type adds a tempting "just run composer on the server" or "build locally on the VPS" path (Laravel `composer install --no-dev`, WordPress `wp core update`, SSR `next build` as a fallback). `php-cli` ships `memory_limit=-1`, and Composer's dependency solver can use several hundred MB.

**How to avoid:**
- Rule: nothing heavier than `tar -x`, `ln`, `php artisan migrate/config:cache`, `systemctl` runs on the VPS. Laravel `vendor/` (built with `--no-dev --optimize-autoloader`), Next `.next/standalone`, Nuxt `.output` are produced in CI and shipped as a release artifact.
- If a server-side build fallback is kept (PROJECT.md says "build local or CI"), run it as a `systemd-run` job with `-p MemoryMax=600M -p MemorySwapMax=0 -p CPUWeight=20 -p OOMScoreAdjust=500` plus `nice`/`ionice`, and explicit `COMPOSER_MEMORY_LIMIT` / `NODE_OPTIONS=--max-old-space-size=...`. A cgroup limit means the job is killed, not MySQL.
- Give MySQL, nginx and the active app units `OOMScoreAdjust=-500` (or at least lower than build jobs).
- Preflight every deploy: refuse to start if `MemAvailable` is below a threshold (blue/green needs room for two instances at once).
- Run PHP CLI tools with `php -d memory_limit=256M` (composer, wp-cli, artisan).

**Warning signs:**
`dmesg | grep -i "killed process"`, MySQL restarts in `journalctl`, `vpsctl` job tray showing a job "failed" with exit 137, swap used > 50% after a deploy, the monitoring collector showing a memory cliff at deploy time.

**Phase to address:** P-Core (job memory cgroup + preflight), re-verified in P-SSR and P-Laravel (CI artifact path). 

---

### Pitfall 2: Symlink swap serves stale PHP code (opcache + realpath cache)

**What goes wrong:**
After `current -> releases/<new>` is swapped, PHP-FPM keeps executing the old compiled scripts for a while, or forever, or a mix of old and new files in one request (old controller, new vendor autoloader). Users see the previous version, or fatal "class not found" errors that appear to be random.

**Why it happens:**
OPcache caches by the path PHP sees. If nginx passes `$document_root` (the `current` symlink path) the cache key does not change when the symlink target does; with default `opcache.revalidate_path=0` PHP never re-resolves it. PHP's realpath cache (`realpath_cache_ttl`, default 120s) adds a second delay. [V: ma.ttias.be "PHP's OPcache and Symlink-based Deploys", TYPO3 issue 99355, Deployer docs "avoid php fpm reloading"]

**How to avoid:**
- In the generated nginx PHP location, always pass the resolved path: `fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name; fastcgi_param DOCUMENT_ROOT $realpath_root;`. Do not enable `open_file_cache` on PHP vhosts (it can cache the resolved symlink).
- Optionally also set `opcache.revalidate_path=1` and keep `opcache.validate_timestamps=1`, `opcache.revalidate_freq=2` globally.
- Understand the limitation: `opcache.*` is `PHP_INI_SYSTEM`; it cannot be set per pool with `php_admin_value`. All pools under one FPM master share one opcache. So WordPress (needs timestamp validation because plugins self-update) and Laravel (would like `validate_timestamps=0`) must agree on the same global setting. Recommendation: `validate_timestamps=1`, rely on `$realpath_root` (new release path = new cache keys), do not depend on FPM reloads for deploys.
- Old release scripts stay in opcache memory as "wasted"; size `opcache.memory_consumption` (128M is enough for 3-4 small apps) and keep `max_wasted_percentage` default so it self-restarts.
- Do not "fix" it with `systemctl restart php-fpm` after each deploy: that drops in-flight requests for every PHP site. Graceful `reload` is the maximum, and only as a fallback.
- Order if a reset is ever used: swap symlink first, then reset; resetting before re-caches the old code.

**Warning signs:**
New release health check passes but footer/version string still shows old build; `php -r 'var_dump(opcache_get_status()["scripts"])'` (via a pool-local status script) lists paths under an old release; errors like `Class ... not found` that vanish after FPM reload.

**Phase to address:** P-Laravel (first PHP type; builds the nginx PHP template), re-checked in P-PHP. Add a deploy smoke test: deploy two releases that print different strings and assert the second is served immediately.

---

### Pitfall 3: Root-run commands execute repo-controlled code (running apps and deploy steps as root)

**What goes wrong:**
`vpsctl` runs as root. If it runs `composer install`, `npm`, `php artisan`, `wp`, or a Node app as root, then any code in the repo or dependencies (composer scripts, npm `postinstall`, artisan commands, a compromised GitHub repo or CI key) executes as root. Files created by root (`storage/logs/laravel.log`, `wp-content/cache`, uploads) later cannot be written by the PHP/Node process, causing 500s that only appear after a deploy.

**Why it happens:**
The agent is a root process by design; the Python-app path may have been simple enough that this was never an issue. Adding frameworks with artisan/wp-cli/composer scripts multiplies the number of "run something in the release dir" steps.

**How to avoid:**
- One Linux user per app (`useradd --system --no-create-home`, name derived and validated). systemd units get `User=`/`Group=`, PHP-FPM pools get `user=`/`group=`; never `www-data` for app code, never root.
- Every "run in release dir" step goes through one helper: `systemd-run --wait --pipe -p User=<app> -p MemoryMax=... -p ProtectSystem=strict -p ReadWritePaths=<release> <shared> ...` (or `runuser -u <app> --`). artisan migrate, config:cache, wp-cli, composer all use it. Add a unit test in DRYRUN that asserts no command in the app-type code paths is exec'd without the helper.
- systemd hardening for Node/worker/queue units: `NoNewPrivileges=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`, `ReadWritePaths=` limited to shared/storage, `MemoryMax`, `TasksMax`.
- Extract release artifacts with `tar --no-same-owner --no-same-permissions` into a staging dir, validate, then `chown -hR` (never follow symlinks) and `mv`. An app-writable directory can contain a symlink; a root `chown -R`/`chmod -R`/`cp -r`/restore that follows it is a local privilege escalation (CONCERNS.md already asks to review every `chmod`/`chown` under `/srv/apps`; this is the specific hazard).
- Per-pool `open_basedir` including both the release real path and `shared/` real path (open_basedir compares real paths; symlink-only paths cause confusing "not within allowed path" errors).

**Warning signs:**
`find /srv/apps -user root -not -path '*/repo.git/*'` returns files in `shared/` or release dirs; `ps -eo user,cmd` shows `node`/`php-fpm: pool` as root; 500 errors "Permission denied" for `storage/logs` right after `artisan` ran from a job.

**Phase to address:** P-Core (the helper, user model, hardening defaults). Everything after depends on it, so do it first.

---

### Pitfall 4: A bad nginx or php-fpm config reaches `sites-enabled` / `pool.d` and the next reload or reboot takes down the live site

**What goes wrong:**
A new vhost (for example a `listen 443 ssl` block pointing to a certificate that does not exist yet) is written into `sites-enabled`. `nginx -t` fails, the deploy aborts, but the file stays. The next unrelated trigger (certbot renewal deploy-hook, logrotate `nginx -s reopen`/reload, `apt` upgrade, or a reboot) then fails or, on boot, nginx does not start at all: the live site is down. The same applies to a broken `pool.d/<app>.conf` for php-fpm: a restart/boot fails and all PHP sites go down.

**Why it happens:**
`nginx -t` validates the whole configuration, so one bad file blocks reloads for every site; code that writes then tests then "returns an error" without removing the file leaves a landmine. Existing CONCERNS.md already notes that a failure between vhost write and rollback leaves nginx pointing at a stopped release.

**How to avoid:**
- Transactional config change as a single helper used by every app type: take a global `flock` (`/run/vpsctl-nginx.lock`) -> write to temp file -> install into place -> `nginx -t` -> on failure restore the previous file (or remove the new one) and `nginx -t` again to prove the tree is healthy -> `systemctl reload nginx` (never restart) -> verify (see Pitfall 5).
- Same for php-fpm: write pool -> `php-fpm<ver> -t` -> `systemctl reload php<ver>-fpm`; on failure remove the pool file. Pool/vhost filenames must be deterministic per app so removal is exact.
- Two-stage TLS vhost: stage 1 HTTP-only vhost (with `/.well-known/acme-challenge/` location), issue the cert, stage 2 swap to the 443 vhost. Never write the 443 block before `fullchain.pem` exists.
- Prefer `certbot certonly --webroot` over `certbot --nginx`: the nginx plugin edits live config files itself, outside the transactional helper.
- Add a "config tree health" check to the status page: `nginx -t` and `php-fpm -t` results as a first-class "needs attention" item, plus an alert, so a landmine is seen immediately.
- Disable `needrestart` auto-restart and noninteractive prompts during package jobs (`DEBIAN_FRONTEND=noninteractive`, `NEEDRESTART_MODE=l`) so installing PHP/Node packages on Ubuntu 22.04 cannot restart nginx/MySQL behind your back [E; verify on the VPS].

**Warning signs:**
`nginx -t` fails on a quiet box; `systemctl status nginx` shows "reload failed"; a vhost file without a matching app in state; certificate paths in a vhost that do not exist.

**Phase to address:** P-Core (helper + a fake-nginx unit test; CONCERNS.md already lists this gap as "Missing Critical Features"). Reused by every later phase.

---

### Pitfall 5: `nginx -t` passes, reload "succeeds", and the new vhost is still wrong (silent reload failures, wrong site served)

**What goes wrong:**
`nginx -t` only checks syntax and file existence. A reload can still fail at runtime (port bind, permission on certificate read by the worker context, upstream socket path missing), leaving the old config running while the dashboard reports success. Or the new `server_name` collides with an existing vhost (nginx only warns "conflicting server name") and the request is served by the live site or vice versa.

**Why it happens:**
`systemctl reload` returns 0 once the signal is delivered; the failure goes to the error log. Duplicate/overlapping `server_name` is a warning, not an error.

**How to avoid:**
- After reload, verify through nginx itself: `curl --resolve <domain>:80:127.0.0.1 -H` (and `:443` once TLS exists) against a known health path and assert expected status and a marker (`X-App` header added per vhost, or the app health body). Treat anything other than the expected app as failure and roll back the vhost.
- Pre-check uniqueness of `server_name`+`listen` across all existing vhosts (including adopted ones) before writing; reject duplicates in the wizard and in vpsctl.
- Check `journalctl -u nginx --since` / `nginx error.log` for `[emerg]` after reload and surface it.
- Unix socket paths / ports are resolved from a single registry (see Pitfall 11), not recomputed in the template.

**Warning signs:**
Domain returns the other app's content; health check green but DNS-name requests hit a different app; "conflicting server name" in `nginx -t` output (currently just printed, ignored).

**Phase to address:** P-Core (verify-after-reload step), P-Wizard (uniqueness validation).

---

### Pitfall 6: Migrations break the still-serving old release or fail halfway (blue/green + DB)

**What goes wrong:**
`php artisan migrate --force` runs before activation while the old release is still serving live traffic. A destructive migration (drop/rename column) breaks the old release immediately, so "old version kept on failure" is no longer true: rollback swaps code back but the schema is already ahead. A migration that fails midway on MySQL leaves a partially applied state (MySQL DDL is not transactional), and the deploy "failure keeps old release" promise silently excludes the database. Also: `artisan migrate` without `--force` prompts for confirmation in production and hangs a non-TTY job forever.

**Why it happens:**
Blue/green was designed around stateless processes. Adding a database introduces a shared mutable component with no blue/green.

**How to avoid:**
- Always `--force` and `--no-interaction`; give the job a hard timeout (`RuntimeMaxSec`).
- Take a `pre-migrate` DB dump using the existing pre-restore snapshot machinery before migrating (skip or warn when the DB is large; record the dump path in the release record so the rollback UI can offer "restore DB from pre-migrate snapshot").
- Document and enforce expand/contract in the wizard help: migrations must be backward compatible with the previous release (add nullable columns; drop only in a later deploy). Rollback UI must say "code rolled back, database NOT rolled back".
- Order in the deploy pipeline: preflight -> unpack -> link shared -> `config:cache` -> migrate -> start new instance/health check -> swap -> restart workers. If migrate fails: do not swap, keep the old release, alert, show output tail.
- Serialize with a per-app deploy lock so two CI runs cannot migrate concurrently.
- Make migrate opt-in per app (`run_migrations: true/false`) with explicit default true for Laravel, false for WP/plain PHP.

**Warning signs:**
Spike of 5xx on the old release at the exact time a deploy starts; `migrations` table out of sync with the releases; a deploy job that never finishes (waiting on a prompt).

**Phase to address:** P-Laravel.

---

### Pitfall 7: Laravel queue workers keep running old code (or never restart) after deploy

**What goes wrong:**
Workers are long-lived PHP processes. After a deploy they continue to run the old release's code (and old job classes) until restarted. Conversely, restarting incorrectly kills a job mid-run, or the worker restarts into a half-switched `current`. Jobs serialized by the old release get processed by the new code (class renamed -> `__PHP_Incomplete_Class`).

**Why it happens:**
`php artisan queue:restart` only writes a timestamp into the **cache**; workers poll it and exit gracefully, relying on a supervisor to restart them. If the app's cache store is per-release (e.g., a `file` cache under a non-shared `storage/framework/cache`) or `array`, the signal never reaches the old workers. Supervisors/systemd must be configured with `Restart=always`. [V: Laravel docs/Forge docs and community reports that `queue:restart` is unreliable on some setups and a service restart in the post-release hook fixes it]

**How to avoid:**
- Do not rely on `queue:restart`. In the activation sequence, after the symlink swap and a passing health check, run `systemctl restart <app>-queue` (or `try-restart`) explicitly. Give the unit `TimeoutStopSec=` long enough for the longest job, `KillSignal=SIGTERM`, `Restart=always`, `RestartSec=3`, and `StartLimitBurst` so a crash loop alerts instead of spinning.
- Worker command: `php artisan queue:work --max-time=3600 --max-jobs=1000 --memory=128 --tries=3` with `MemoryMax=` on the unit; leak-prone workers recycle themselves.
- `shared/storage` (including `framework/cache`) must be shared across releases (symlinked) so any file-cache-based signal is shared as well; document "queue connection `sync` means no worker is needed", and have the wizard hide/skip the worker unit in that case.
- Restart workers also on rollback.
- Add to monitoring: unit active, `NRestarts`, `failed_jobs` count (if DB queue), age of oldest job. A worker that is "active" but stuck is the common silent failure.

**Warning signs:**
Jobs fail with class-not-found after a deploy; `ps` shows the worker's start time older than the current release; `failed_jobs` grows after each deploy.

**Phase to address:** P-Laravel.

---

### Pitfall 8: Laravel scheduler runs twice (or not at all), including during deploys

**What goes wrong:**
`schedule:run` fires from two places (a cron entry the user also added by hand, a `schedule:work` supervised loop, and the panel's timer), so emails are sent twice. Or the timer fires against a release mid-switch and logs "Could not open input file: artisan", leaving an overlap lock in the cache that blocks later runs for the lock TTL. [V: Laracasts/Laravel News threads on duplicate scheduler runs and locks held across a deploy]

**Why it happens:**
There are several ways to run the scheduler and none is canonical; `onOneServer()` only protects across servers sharing a cache, not against two local invokers. Blue/green means two releases can exist at once.

**How to avoid:**
- Exactly one mechanism: a systemd timer (`OnCalendar=*-*-* *:*:00`, `AccuracySec=1s`, `Persistent=false`) running `php artisan schedule:run` as the app user; unit name fixed per app; wizard never offers `schedule:work`. Make the timer enable/disable part of the app lifecycle (`app-delete`, adopt).
- The timer unit must `WorkingDirectory=/srv/apps/<app>/current` and use `ExecCondition=` / a tiny wrapper to skip if a deploy lock is held (so it never runs on a half-switched tree).
- Document that tasks should use `withoutOverlapping()` with a short `expiresAt`; wizard help should warn that task output/time zone follows `config('app.timezone')` (UTC default) vs panel timezone Asia/Ho_Chi_Minh.
- For multi-server: if the same Laravel app is ever deployed to 2+ servers, require `onOneServer()` + shared cache. Otherwise the scheduler timer must exist on exactly one server (state it in the app spec).
- Inventory check in the audit: detect pre-existing cron lines or units invoking `schedule:run` for adopted apps.

**Warning signs:**
Duplicate emails/notifications at minute boundaries; two `schedule:run` processes in `ps`; scheduled tasks silently stop after a deploy.

**Phase to address:** P-Laravel.

---

### Pitfall 9: Laravel `storage/` and `bootstrap/cache` permissions, ownership and release layout

**What goes wrong:**
- `storage/` lives inside each release, so uploads, sessions and logs vanish after the next deploy (or after rollback).
- `storage` symlinked to `shared/storage` but subdirs (`framework/{cache,sessions,views}`, `logs`, `app/public`) missing -> 500 on first request.
- Files owned by root/another user (artisan run as root, restored from backup as root) -> "Permission denied" writing log/view cache.
- `bootstrap/cache` shared between releases -> new release's cached config/routes leak into the old release (or reverse) and cause wrong behaviour.
- `php artisan storage:link` creates `public/storage -> /abs/path/to/old release`, dangling after release cleanup.
- Document root set to project root exposes `.env`.
- Config cached in CI bakes the CI environment into `bootstrap/cache/config.php`.

**Why it happens:**
Laravel assumes a persistent project directory; the release/shared model needs explicit mapping.

**How to avoid:**
- Fixed layout per release: `storage -> ../../shared/storage` (relative), `.env -> ../../shared/.env`, `bootstrap/cache` stays inside the release (created, writable by app user), `public/storage` recreated per release with a relative link (`php artisan storage:link --relative`, or `ln -sfn ../../shared/storage/app/public`).
- On app creation, create the full `shared/storage` tree with correct ownership and mode (directories 0755, files 0644, only `storage` and `bootstrap/cache` writable, never 0777). nginx reads `public/` and `storage/app/public` as "other", so keep world-read and do not use umask 077 for the app user, otherwise nginx serves 403 on uploaded files.
- `config:cache`, `route:cache`, `view:cache` run on the server, after `.env` is linked, as the app user, never in CI.
- Document root is always `<release>/public` (via `$realpath_root`); deny `.env`, `.git`, `composer.*` at nginx level as defence in depth.
- `APP_KEY` generated once at app creation, stored in shared `.env`, included in backups; never regenerated by deploy. `APP_DEBUG=false`, `APP_ENV=production` defaults in the wizard.
- Set `LOG_CHANNEL=daily` with `LOG_DAILY_DAYS` (or logrotate) so `laravel.log` does not fill a small disk.

**Warning signs:**
`laravel.log` not written or owned by root; 500 with "The stream or file could not be opened"; uploads missing after deploy; `public/storage` link broken (`find -xtype l`).

**Phase to address:** P-Laravel.

---

### Pitfall 10: PHP-FPM pool sizing blows the memory budget

**What goes wrong:**
Each app gets its own pool with distro defaults (`pm=dynamic`, `pm.max_children=5`, `pm.start_servers=2`). Three PHP apps = 6+ idle workers at 40-120MB each, before MySQL (tuned for 2GB), nginx and the Python app. A traffic burst (or a bot crawling WordPress) spawns `max_children` workers each pulling `memory_limit` and the box swaps to death. The opposite mistake, `max_children=1-2` with slow requests, produces timeouts under mild load.

**Why it happens:**
`max_children` is picked without measuring per-worker RSS; `memory_limit` (per request cap) is confused with actual footprint; multiple PHP versions each run a separate FPM master.

**How to avoid:**
- Default per-pool template: `pm = ondemand`, `pm.max_children = 3` (2 for tiny apps), `pm.process_idle_timeout = 10s`, `pm.max_requests = 300-500`, `php_admin_value[memory_limit] = 128M` (256M for WordPress admin/Woo only on request), `request_terminate_timeout = 60s`, `slowlog` on. Idle cost then approaches zero, matching the "idle cost near zero" constraint.
- Budget rule in vpsctl preflight: `sum(max_children * measured_rss_p95)` of all pools plus MySQL + Node + nginx must stay under about 70% of RAM; wizard shows the budget and blocks (with override) when exceeded. Measure RSS from running workers of an app of the same type; start from Laravel ~50MB, WordPress ~70-120MB as [E] assumptions, replace with measurements.
- Use ONE PHP version for all PHP apps unless an app truly needs another; each extra version adds a master process, separate opcache and separate extension set.
- Enable `pm.status_path` per pool (reachable only on a local socket/location) so the monitoring collector can alert on "max_children reached" (also appears in the FPM log).
- nginx: set `fastcgi_read_timeout` aligned with `request_terminate_timeout`; `client_max_body_size` and PHP `upload_max_filesize`/`post_max_size` must all be raised together or uploads fail with 413 at 1MB (default nginx limit).

**Warning signs:**
`WARNING: [pool x] server reached pm.max_children setting` in the FPM log; swap in use; 502/504 bursts; `ps` shows many `php-fpm: pool` processes after crawler traffic.

**Phase to address:** P-Laravel (template and budget), verified again in P-PHP with a WordPress sample.

---

### Pitfall 11: Next.js standalone deployed without `public/` and `.next/static`, and `NEXT_PUBLIC_*` baked at build time

**What goes wrong:**
- `next build` with `output: 'standalone'` creates a self-contained server but does **not** copy `public/` and `.next/static`; deploying only `.next/standalone` gives a site with 404 for all JS/CSS/images. [V: Next.js docs "output"]
- `NEXT_PUBLIC_*` values are inlined into the client bundle at build time. Editing them in a panel "env" form and restarting the service does nothing. Server-only env (read at request time) does apply on restart, so users get inconsistent behaviour. [V: Next.js docs/Pantheon docs]
- `.env*` files present at build are copied into `.next/standalone`; secrets leak into the artifact unless the build env is separated.
- Standalone binds to the `HOSTNAME` env var (default all interfaces); without `HOSTNAME=127.0.0.1` the blue/green ports are exposed publicly (only ufw saves you) [E].
- Old tab -> new deploy: HTML references `/_next/static/<oldBuildId>/...` chunks that no longer exist, giving ChunkLoadError after every deploy (blue/green deletes the old release's static files).
- Image optimization (`sharp`) and ISR write to `.next/cache`; release dirs owned read-only or reaped between releases lose it, and image optimizer is a memory hog on 2GB.
- Nuxt has the same shape: `.output` is self-contained but runtime config is read from `NUXT_*` env at start, while `NUXT_PUBLIC_*` are also runtime for Nuxt but anything used at build/prerender is baked.

**Why it happens:**
Docs show Docker flows where `COPY` steps are explicit; panel authors forget them. Build-time vs run-time env is invisible in a generic "env vars" UI.

**How to avoid:**
- The CI workflow generator for SSR assembles the artifact explicitly: `.next/standalone` + `cp -r public .next/standalone/public` + `cp -r .next/static .next/standalone/.next/static`, then tars it. Add a post-unpack check on the VPS: required files exist (`server.js`, `.next/static`, `public` if the repo has one); fail the deploy before activation otherwise.
- Env model in the spec has two classes: `build_env` (stored as GitHub Actions variables/secrets, requires a rebuild; the panel UI says "Apply = trigger a new deploy", with a button that dispatches the workflow) and `runtime_env` (shared env file, apply = restart/blue-green). UI labels `NEXT_PUBLIC_*` automatically as build-time.
- Keep `.env*` out of the artifact (build with env from CI vars only; exclude `.env*` when taring).
- Unit: `Environment=HOSTNAME=127.0.0.1 PORT=<port> NODE_ENV=production`, `ExecStart=/opt/node/<ver>/bin/node server.js` (never `npm start`: npm does not forward SIGTERM, so graceful shutdown becomes a hard kill and in-flight requests drop).
- Skew protection: serve `/_next/static/` from a location that falls back across the previous N releases' static dirs (nginx `try_files` over `current` and `previous`), or keep static assets of the last release for at least the retention period. Cap with the release prune.
- Mount a shared, writable `shared/next-cache` for `.next/cache`.
- Set `--max-old-space-size` to ~70% of `MemoryMax` so V8 GCs before the cgroup kill; otherwise a restart loop appears under load.

**Warning signs:**
Blank unstyled page after deploy; 404 on `/_next/static/*`; browser console ChunkLoadError after a deploy; `ss -ltn` shows the app bound to `0.0.0.0:810x`; env change "has no effect".

**Phase to address:** P-SSR (generator, artifact check, env model, nginx static fallback).

---

### Pitfall 12: Blue/green is applied blindly to workers and DB-backed apps (double processing, double memory, port collisions)

**What goes wrong:**
- A Node worker without HTTP has no port to health-check. Blue/green starts new before stopping old, so for a period two copies consume the same queue or run the same `node-cron` job (duplicate emails, duplicate payments).
- Two instances of an SSR app at once on 2GB doubles memory during every deploy.
- Port pair 8100/8101 is hard-coded per app family in current code; adding Node/Next apps collides with another app's pair or with defaults such as 3000.
- A Node app binds to `0.0.0.0` and is reachable directly on 810x.

**Why it happens:**
Blue/green was designed for stateless HTTP behind nginx. Worker, scheduler and singleton roles need a different strategy.

**How to avoid:**
- Spec field `strategy: bluegreen | recreate`. HTTP apps default to bluegreen. Workers/consumers/schedulers default to `recreate` (graceful stop of old with `TimeoutStopSec`, then start new; health = active for N seconds with `NRestarts` unchanged and, optionally, a heartbeat file/line in the journal). Make this explicit in the wizard text ("short gap, no double processing").
- Port registry: a single allocator in vpsctl state (per server) that hands out ports from a range, checks `ss -ltn` and the registry, reserves two per HTTP app, and refuses reuse; never derives ports from names.
- Preflight memory check before starting the second instance; stop the old one promptly after cutover (not "after N minutes").
- Bind check: after start, assert listening address is 127.0.0.1 (or a unix socket); fail activation otherwise.
- Singleton PHP things too: scheduler timer is already singleton (Pitfall 8); queue workers with multiple processes are fine because they share the DB queue.

**Warning signs:**
Duplicate side effects around deploy times; `MemAvailable` low only during deploys; "address already in use" on activation.

**Phase to address:** P-Core (port registry, strategy field), P-Node (worker semantics).

---

### Pitfall 13: Let's Encrypt/certbot failures because DNS is not pointing yet (and rate limits)

**What goes wrong:**
The wizard creates the app, then immediately runs certbot for a domain whose A (or AAAA) record still points elsewhere. HTTP-01 fails repeatedly. Let's Encrypt has a failed-validation limit and a duplicate-certificate limit (weekly for identical name sets); retries from a "Create app" button hit them and block issuance for hours/days. Also: an old AAAA record pointing to another host fails validation because Let's Encrypt prefers IPv6; Cloudflare orange-cloud proxying breaks HTTP-01 unless handled; a stale `server_name` vhost on port 80 redirects `/.well-known/` to HTTPS before the cert exists. [V: Let's Encrypt rate-limits docs; staging environment is recommended for testing; revoking does not reset duplicate limit]

**Why it happens:**
Cert issuance is treated as a step of "create app" rather than a conditional, retryable stage with prerequisites.

**How to avoid:**
- Create-app never fails because of TLS. Phases: (1) app created and served on HTTP, (2) "Enable HTTPS" as a separate action/step that is available only when preflight passes.
- Preflight before certbot: resolve A and AAAA of the domain (via the server's resolver and a public resolver), compare with the server's public IP (and flag any AAAA that does not belong to this server), fetch a token file from `http://<domain>/.well-known/acme-challenge/<random>` through the server itself from a public vantage point if possible (at minimum from the VPS via the public IP), run `certbot certonly --webroot --dry-run` (uses staging) first, then the real issuance.
- Persist attempt counters per domain in state: after 2 consecutive failures, disable the button for an hour and show the reason (DNS value found vs expected) instead of retrying.
- Use staging (`--test-cert` / `--dry-run`) in all automated tests and for the sample apps used to validate the wizard; never loop real issuance in tests.
- Renewal: `certbot renew` deploy-hook is `systemctl reload nginx`; confirm the timer exists and surface "cert expires in N days" with an alert at 14 days (the audit already lists certs).
- One cert per domain set; do not add/remove names from existing certs in a loop (changes the duplicate key).

**Warning signs:**
`Too many failed authorizations` or `too many certificates (5) already issued for this exact set of domains`; certbot error mentioning `Invalid response` / `Timeout during connect`; domain resolves to a different IP.

**Phase to address:** P-Wizard (staged flow + preflight), with the HTTP-only vhost template in P-Core.

---

### Pitfall 14: WordPress does not fit the immutable-release model (plugin updates, uploads, wp-config, wp-cron)

**What goes wrong:**
- WordPress modifies itself: plugin/theme/core auto-updates and uploads write into `wp-content`. If each deploy ships a new release directory, updates done in wp-admin are lost at the next deploy, or wp-content in a release dir is wiped/rolled back with the release.
- Making everything writable by the web user (chmod 777 / chown www-data) "to make updates work" lets a plugin vuln write PHP into the site.
- `wp-config.php` with DB credentials ends up inside the web root of a release and in git.
- `wp-cron.php` runs on page views: unreliable on a low-traffic site, runs extra PHP processes under bursts, and loopback HTTP requests fail with auth or firewall quirks.
- Rolling back code but not `wp-content/plugins` leaves plugins mismatched with the DB.
- PHP executed in `wp-content/uploads` (upload-based shell).
- `xmlrpc.php` / `wp-login.php` brute force costing FPM workers (see Pitfall 10).

**Why it happens:**
The panel is release-oriented because Python/Node/Laravel apps are immutable; WordPress is a stateful app.

**How to avoid:**
- Treat WordPress and plain PHP as a different strategy: `layout: inplace` (no blue/green) with `wp-content` fully shared/persistent. Offer two supported modes and pick one for MVP: (a) "managed in place": code lives in `/srv/apps/<app>/site`, updates happen inside WordPress or via `wp-cli`, panel "deploy" is disabled or limited to a pre-update backup + `wp core/plugin update` as the app user; (b) "git-managed theme/plugin" where only a specific subdirectory is deployed. Do not attempt full release swaps for WordPress.
- Ownership: code owned by the app user, FPM runs as that same user; keep wp-content writable only by the app user (755/644). Do not use 777 and do not hand ownership to `www-data` (nginx only needs read). `DISALLOW_FILE_EDIT=true`; decide explicitly about `WP_AUTO_UPDATE_CORE` and plugin auto-updates.
- `wp-config.php` created by the wizard outside the docroot or mode 640, DB credentials from existing per-app DB provisioning, salts generated by the agent; excluded from any git deploy; included in backups.
- Disable wp-cron: `define('DISABLE_WP_CRON', true)` plus a systemd timer every 5 minutes running `wp cron event run --due-now` as the app user (same single-mechanism rule as Pitfall 8).
- nginx: `location ~* /wp-content/uploads/.*\.php$ { deny all; }`, `location ~ \.php$` guarded by `try_files $uri =404` (and `cgi.fix_pathinfo=0`), rate limit `wp-login.php` and block/limit `xmlrpc.php`; enable the existing fail2ban jail.
- Run wp-cli only as the app user (`--path`, `--skip-plugins` when necessary) with a memory cap (`php -d memory_limit=256M`); running as root creates root-owned files that break updates.
- HTTPS awareness: ensure `fastcgi_param HTTPS on` when TLS is terminated at nginx; otherwise infinite redirect loops or mixed content.

**Warning signs:**
Plugins "disappear" after a deploy; WordPress admin shows "could not create directory"; files under `wp-content` owned by root/www-data mix; `wp-cron.php` hits in access log; PHP files appearing in `uploads/`.

**Phase to address:** P-PHP (explicit design decision, document in the phase's context before planning).

---

### Pitfall 15: Backups miss or mishandle non-DB state (uploads, `.env`, storage) and restores break ownership

**What goes wrong:**
- Existing backup covers DB + selected `shared` files. For Laravel (`storage/app`, `.env`, `APP_KEY`) and WordPress (`wp-content/uploads`, `wp-config.php`, installed plugins) the irreplaceable state is in directories the backup definition does not include; the restore then yields a working DB with missing media and an unusable `APP_KEY`.
- Uploads dirs can be GBs: daily tar on a 1 vCPU box saturates disk I/O and CPU (impacting the live site), the pull to local copies GBs daily, and the pre-restore snapshot doubles the disk need.
- Tar of live-changing directories gives inconsistent files; cache directories (`storage/framework/cache`, `wp-content/cache`, `wp-content/upgrade`, `node_modules`) inflate size.
- Restore running as root extracts files as root, or follows symlinks planted in the app-writable dir (Pitfall 3); the app then cannot write.
- Backups include `.env`/`wp-config.php` secrets and are pulled to the local machine unencrypted.

**Why it happens:**
The backup was designed for Python+MySQL apps whose state is the DB.

**How to avoid:**
- Spec declares `persistent_paths` per app type (Laravel: `shared/storage/app`, `shared/.env`; WordPress: `wp-content/uploads`, `wp-content/plugins`, `wp-content/themes` (if in-place), `wp-config.php`) and backups include exactly those, with excludes for cache dirs. The wizard shows what will be backed up and estimated size (`du` at create time and in the Backup tab).
- Size policy: warn above a threshold (e.g. 500MB), run backup with `nice -n 19 ionice -c3`, use `--one-file-system`, exclusion list, and for large uploads support "uploads: weekly, DB: daily" or `rsync`-style incremental pull instead of full tar daily; check free disk before backup and before the pre-restore snapshot.
- `mysqldump --single-transaction --quick` (no table locks on InnoDB).
- Restore: extract to staging with `--no-same-owner`, never follow symlinks, then `chown -hR <app>:<app>` and fix modes; verify post-restore with a health check and a write test (touch/rm in `storage`).
- Treat the local pulled copy as sensitive: file mode 0600, documented. Optional encryption (`age`/`gpg`) as a later improvement.
- Keep SHA256 verification (already present) and add a restore drill on a scratch app per app type (CONCERNS.md lists "no automated restore test").

**Warning signs:**
Backup duration/size growing; restore leaves media missing; Laravel decrypt errors after restore; disk > 80%.

**Phase to address:** P-Laravel and P-PHP for the definition; P-Core for size/IO safeguards.

---

### Pitfall 16: Wizard validation gaps (client-only checks, derived-name collisions, injection into generated files)

**What goes wrong:**
The wizard validates in JS/PHP only; `vpsctl` trusts the spec. Derived resources collide or are malformed: app name -> Linux user (max 32 chars, `[a-z_][a-z0-9_-]*`), MySQL database (64 chars) and DB user (32 chars in MySQL 8), systemd unit name, PHP pool name, socket path, nginx filename. `my-app` and `my_app` map to the same DB; a name like `default`, `root`, `mysql`, `vpsportal` or another system user is accepted; domain with a trailing dot, uppercase, wildcard or port; document root `../../etc`; env values with newline, `$`, `%`, quotes break systemd `EnvironmentFile`/`Environment=` (systemd interprets `%` and handles quotes differently than dotenv), or inject extra `ExecStartPre=` lines; repository URL or build command fields interpreted by a shell.

**Why it happens:**
The JSON spec was "the most error-prone step" (PROJECT.md); a wizard that merely generates the same JSON moves the problem unless validation moves with it. Generated artifacts (unit files, nginx, pool, `.env`) are text templates, and any unescaped value is an injection into root-owned config.

**How to avoid:**
- One validation function per field in `vpsctl` (authoritative), tested with the existing "feed malformed names" test suggested in CONCERNS.md. The wizard calls a `vpsctl validate-spec <json>` dry-run command to show server-side errors inline, so there is a single source of truth.
- Derive all names from one canonical `slug` (lowercase `[a-z][a-z0-9-]{1,30}`), check uniqueness against state + live system (users, units, vhosts, pools, DBs, ports) and a reserved-name list; show the derived names in the wizard before confirming.
- Templates only accept validated tokens; values for env files are written with a strict encoder (reject newlines/NUL; escape `%` and `$` where systemd interprets them; use `EnvironmentFile=` with a `KEY=value` file generated by vpsctl, not Laravel's `.env` parser format, and keep Laravel's `.env` as a separate file only Laravel reads).
- Never put free-form commands into root-executed units. Build commands live in the CI workflow (runs on GitHub), not on the VPS; start commands come from per-type templates (`node server.js`, `php artisan queue:work`), only "advanced" JSON may override with an allowlist (binary path under `/opt/node` or release dir, args as list).
- Document-root/subpath fields: reject `..`, absolute paths, symlinks; resolve under release dir with `realpath` and assert prefix.
- Create-app as an idempotent journal: each step (user, dirs, DB, pool, vhost, unit, timer, key) records completion; failure leaves a resumable state with "resume/cleanup" button; no orphan units/DB users. Test a failure injected at each step.
- Pre-flight capability check: selected app type requires installed runtimes (PHP version/extension list, composer availability only if used, Node version under `/opt/node`, wp-cli for WordPress) and shows "install prerequisite" with the existing install jobs instead of failing at step 6.
- Provide a per-type `defaults` object (memory limits, pool pm settings, health path) so the form has few mandatory inputs.

**Warning signs:**
Names with uppercase/underscore accepted; two apps sharing a DB name; `systemctl daemon-reload` warnings after create; a unit file containing unexpected lines; half-created apps in state.

**Phase to address:** P-Wizard (with the validate command introduced early in P-Core so each type's phase adds only its schema).

---

### Pitfall 17: SSH host key trust and multi-server confusion (wrong server targeted, stale state, version skew)

**What goes wrong:**
- `StrictHostKeyChecking=accept-new` trusts the first key seen. Adding the second/third server through the wizard means anything answering at that address once is trusted forever (CONCERNS.md). A rebuilt VPS (new host key) leads to "REMOTE HOST IDENTIFICATION HAS CHANGED" and the quick fix `ssh-keygen -R` silently re-trusts an attacker.
- Dashboard shows server A's apps while a second browser tab switched to server B; a destructive action (delete app, restore, drop DB) submitted from the stale tab hits the wrong server.
- State/cache/backups are keyed by app name only: two servers each with `blog` collide in local backup pulls, inventory caches, CI key files, `known_hosts` entries, job logs.
- Servers run different `vpsctl` versions (the owner may redeploy the agent on one server only); the dashboard sends a new command/spec field to an old agent that ignores or rejects it. Or the second server is not Ubuntu 22.04 / lacks `/opt/node`, PHP version differs, MySQL tuned for a different RAM size, and assumptions in vpsctl break.
- Resource differences: a template tuned for 2GB applied on a 1GB server.

**Why it happens:**
Single-server assumptions leaked into identifiers (names, paths, session state). The switcher exists but is a UI concept, not enforced in the request path.

**How to avoid:**
- Add-server flow: connect with `StrictHostKeyChecking=yes` to a pre-populated known_hosts that the user filled by confirming the fingerprint (shown in the UI, compared to the fingerprint the provider/console shows, `ssh-keyscan` + `ssh-keygen -lf`). Key change = hard stop with a dedicated screen ("Host key changed, expected X, got Y") and a deliberate "I rebuilt this server" action requiring typed confirmation; never auto-remove.
- Servers have a stable immutable `server_id` (UUID/slug), used for: state directory (`~/.vpsportal/servers/<id>/`), known_hosts entry, SSH ControlPath, backup pull directory, CI key labels, job IDs. Hostname/IP are attributes, editable.
- Every POST (`?act=`) carries `server_id`; server-side rejects if it differs from the session's active server or just uses the posted `server_id` as the only authority (no hidden "current server" state). Destructive confirm dialogs show server name (and an environment badge, e.g. prod vs lab) and require typing app name + server name for delete/restore.
- On connect, the dashboard calls `vpsctl version` + `capabilities` (list of supported app types/spec versions, PHP/Node runtimes installed, RAM, free disk). The wizard disables app types the agent does not support and shows "update agent" instead of sending unknown commands; the agent returns an error for unknown spec fields (strict schema) rather than ignoring them. Agent redeploy to a server remains an explicit per-server action (user's memory: updating the agent on one server is pre-approved only for that case; other server changes need confirmation).
- Resource-aware defaults from the `capabilities` response (RAM-based pool sizes, MemoryMax).
- Test with a fake-ssh harness that simulates two servers with different versions and verify no cross-contamination (tests dir already has a fake-ssh).

**Warning signs:**
Same app name appears on two servers with shared backup folder; `known_hosts` has entries by alias not by IP/key; "unknown command" errors from vpsctl; a deploy applied to the other server.

**Phase to address:** P-Multi (identifier model and handshake should be designed early, before P-Wizard, since the wizard writes to per-server state; do at least the `server_id` + capability handshake in P-Core).

---

## Moderate Pitfalls

### Pitfall 18: Native modules and runtime versions differ between CI and VPS

**What goes wrong:** CI builds on `ubuntu-latest` (glibc from a newer Ubuntu), VPS is Ubuntu 22.04 (glibc 2.35): prebuilt/compiled native Node modules (`sharp`, `bcrypt`, `better-sqlite3`) or PHP extension/version mismatch (CI on PHP 8.3, VPS on 8.2: `composer` platform check fatal, new syntax). **Prevention:** workflow generator pins the runner to `ubuntu-22.04` and the language version to the VPS-installed one (read from the app spec/agent capabilities); `composer install --no-dev --classmap-authoritative` uses `config.platform.php` or `--ignore-platform-reqs` only deliberately; per-app Node version resolved to an absolute `/opt/node/<ver>/bin/node` path in the unit (no `nvm`, no `PATH` lookup). Related: also update `actions/checkout`/`setup-node` to v5 (CONCERNS.md). **Phase:** P-Node/P-SSR/P-Laravel.

### Pitfall 19: Release directories fill the disk (vendor, node_modules, standalone, shared uploads)

**What goes wrong:** Laravel `vendor/` (50-100MB) and Next standalone (50-150MB) x retained releases x apps on a small disk, plus pre-migrate dumps and backups. **Prevention:** default `keep_releases=3` for new types, prune after each successful deploy, preflight free-disk check (needs artifact size x 3), disk usage KPI per app in the overview with alert threshold, exclude `shared/` from release pruning. **Phase:** P-Core.

### Pitfall 20: Node app health check is shallow or wrong for each type

**What goes wrong:** Health check only tests TCP or `/`; an SSR app returns 200 for a broken backend; a redirect to login counts as healthy or unhealthy inconsistently; the check runs without the right `Host` header and hits the default vhost. **Prevention:** per-type default health path (`/api/health`, `/up`, `/`), explicit expected status set, request through nginx with `--resolve`/`Host` header and also directly on the port; warm-up retries (SSR cold start takes seconds); treat `000` and 5xx as failure (existing), require N consecutive successes, not 1. **Phase:** P-Node/P-SSR/P-Laravel.

### Pitfall 21: Node process management mistakes (PM2, `npm start`, no limits)

**What goes wrong:** PM2 installed "because tutorials do" (extra daemon ~50MB, second supervisor fighting systemd, runs as user not under cgroup limits); `ExecStart=npm start` (signals not forwarded, extra process memory); no `MemoryMax`/`--max-old-space-size`; crash loops hammer CPU on 1 vCPU. **Prevention:** systemd is the only supervisor; `Restart=on-failure`, `RestartSec=2`, `StartLimitIntervalSec=60 StartLimitBurst=5` with an alert when the limit is hit; `TimeoutStopSec=30`; `MemoryHigh` below `MemoryMax`; logs via journald with `SyslogIdentifier=<app>`. **Phase:** P-Node.

### Pitfall 22: Reverse proxy details for Node/SSR apps

**What goes wrong:** Missing `X-Forwarded-Proto/For/Host` (wrong absolute URLs, auth redirects loop), websocket upgrade headers absent, `proxy_read_timeout` default 60s cuts long SSE/streaming responses, `client_max_body_size` 1MB rejects uploads, nginx buffers streaming SSR output. **Prevention:** one proxy snippet in the template with forwarded headers, upgrade map, configurable timeouts/body size per app, `proxy_http_version 1.1`. **Phase:** P-Node/P-SSR.

### Pitfall 23: PHP app serving details (nginx PHP location and TLS awareness)

**What goes wrong:** `fastcgi_pass` pattern without `try_files $uri =404` lets `/uploads/x.jpg/foo.php` execute (path-info attack); `fastcgi_param HTTPS` missing so frameworks generate `http://` URLs or loop; hidden files (`.env`, `.git`) served; `index.php` front controller rule missing for plain PHP vs Laravel vs WordPress; socket permissions (`listen.owner/group/mode` must allow `www-data`). **Prevention:** three vetted nginx templates (laravel/wordpress/plain), `listen.owner=www-data`, `listen.group=www-data`, `listen.mode=0660` for each pool socket named after the app slug, `location ~ /\.(?!well-known)` deny. **Phase:** P-Laravel/P-PHP.

### Pitfall 24: Deploy concurrency and lost updates in `vpsctl` state

**What goes wrong:** Two CI deploys for different apps (or a deploy + dashboard action) run simultaneously and race on the shared state file, nginx config, FPM reload, port allocation. **Prevention:** per-app lock (`flock` on a lock file) for deploy/restore/backup, a global short lock for nginx/FPM/port-registry mutation (see Pitfall 4), atomic state writes (write temp + rename), lock timeouts reported as "another operation is running", and `StartLimit` on timers. **Phase:** P-Core.

### Pitfall 25: Monitoring does not know about the new roles

**What goes wrong:** The collector sees HTTP health but not worker/scheduler/FPM pool state: a queue worker crash-loops or the scheduler stops and nobody is alerted; per-pool memory is not attributed. **Prevention:** per-app role list in the spec (web, worker, scheduler, cron) with unit names; the collector reports each role's active state and restart count; Telegram alert via existing threshold mechanism; FPM `max_children reached` log counter; queue backlog optional. Keep per-minute collector cost low (single `systemctl show` over all units). **Phase:** P-Laravel/P-Node (add roles to the collector as each type lands).

---

## Minor Pitfalls

### Pitfall 26: Time zone drift
PHP/Laravel/WordPress default to UTC; panel and backups use Asia/Ho_Chi_Minh; timers use system time. **Prevention:** set `date.timezone` globally and state the app timezone in the wizard; show times in the panel with an explicit TZ label.

### Pitfall 27: Adopting existing apps (`adopt`) with different layouts
Adopted units/vhosts may use `www-data`, root, other ports. **Prevention:** adopt is read-only analysis first, shows what will change and what will be left, never rewrites an existing vhost in place without the transactional helper; mark adopted apps as "unmanaged user" in the UI until migrated.

### Pitfall 28: Leaving stale pieces after app removal
Deleting an app leaves FPM pool, timer, socket, DB user, logrotate files, CI key line in `authorized_keys`. **Prevention:** `app-delete` derives the removal list from the same manifest created at create-time; show the impact list in the confirm dialog (existing pattern); verify with an inventory diff after delete.

### Pitfall 29: Composer/npm auth for private dependencies
Private repos/packages need tokens on CI only. **Prevention:** keep them in GitHub secrets, never on the VPS; wizard help text states this.

### Pitfall 30: Laravel `APP_URL`, trusted proxies and session cookies
Wrong `APP_URL`, missing `SESSION_SECURE_COOKIE` behind TLS-terminating nginx cause login loops. **Prevention:** wizard sets `APP_URL` from domain + https flag; document `fastcgi_param HTTPS on`.

---

## Technical Debt Patterns

| Shortcut | Immediate Benefit | Long-term Cost | When Acceptable |
|----------|-------------------|----------------|-----------------|
| Run artisan/composer/wp-cli as root from vpsctl | One less user/permission concept | Root-owned files in `storage`/uploads, repo code runs as root | Never |
| One shared `www-data` pool for all PHP apps | Less config, lower RAM | Apps read each other's `.env`; one compromised plugin owns all apps | Never for apps with secrets; acceptable only for a throwaway static PHP page |
| `chmod -R 777 storage` / uploads to "fix" permissions | Fixes 500 quickly | Writable by every local process, PHP shell persistence | Never; fix ownership instead |
| `certbot --nginx` plugin | One command | Edits live nginx files outside the transactional helper | Never in this panel |
| Build on the VPS as a fallback | Works without CI | OOM risk on the live box | Only inside a cgroup-limited `systemd-run` job and flagged "slow/risky" |
| Skipping staging/dry-run for certbot | Faster path to HTTPS | Rate limit lockouts | Only for the final issuance after a passing dry-run |
| Env vars as a single flat key/value form | Simple UI | `NEXT_PUBLIC_*` confusion, secrets in artifacts | Never for SSR; fine for Laravel/Node API with runtime-only env |
| Keeping the WordPress deploy identical to other types | One code path | Plugin updates and uploads lost | Never |
| Hard-coded 8100/8101 ports | No allocator needed | Collisions as soon as the second app of any type exists | Only until P-Core ships the allocator |
| Wizard validation in JS only | Fast feedback | Root agent trusts the input; injection into unit/nginx files | Never; JS is advisory only |

## Integration Gotchas

| Integration | Common Mistake | Correct Approach |
|-------------|----------------|------------------|
| GitHub Actions (build) | `ubuntu-latest` runner and floating language versions; build env `.env` included in artifact; building Laravel config cache in CI | Pin `ubuntu-22.04`, language version equal to VPS runtime, exclude `.env*`, `config:cache` on the VPS |
| GitHub Actions (deploy key) | CI key allowed to run more than `buildenv`/`deploy <sha>` for new types | Keep the allowlist as is; new types extend `deploy` behaviour, not the command surface |
| Let's Encrypt/certbot | Issue on create; retry in a loop | Separate HTTPS step with DNS/IPv6/webroot preflight, `--dry-run` first, attempt counter |
| MySQL per-app DB | Same MySQL user across apps, `localhost` vs socket mismatch for WordPress/Laravel | One DB user per app (existing), host `localhost`, create-time check that app can connect; `DB_HOST` set per type |
| Redis (Laravel cache/queue) | Shared DB index and no password; Redis eviction removes queue jobs | Dedicated DB index or key prefix per app, `maxmemory` with `noeviction` for queue use, bind 127.0.0.1; or prefer the DB queue on this size |
| systemd | Unit files with `Environment=` containing `%`/`$`; `systemctl restart` of live units | Strict encoder, `EnvironmentFile`; `reload`/graceful stop+start for new units only |
| SSH to multiple servers | Alias-based known_hosts and shared ControlPath | Per-`server_id` known_hosts and ControlPath, fingerprint confirmation |
| apt/needrestart | `apt install php-*` restarts services automatically | `NEEDRESTART_MODE=l`, noninteractive, list services needing restart in the job result |
| Telegram alerts | Alert on every deploy-induced blip | Maintenance suppression window during a deploy of that app only |

## Performance Traps

| Trap | Symptoms | Prevention | When It Breaks |
|------|----------|------------|----------------|
| FPM pools with `dynamic` defaults | Idle RAM creeping up, swap use | `ondemand`, `max_children` 2-3, `max_requests` | 3+ PHP apps on 2GB |
| WordPress without page cache | CPU saturated by crawlers on 1 vCPU | nginx `fastcgi_cache` or a cache plugin; rate-limit bots; `xmlrpc` off | A few requests/sec of uncached traffic |
| Two SSR instances during blue/green | Memory dip every deploy | Preflight `MemAvailable`, stop old promptly, lower `MemoryMax` per instance | 2 SSR apps + MySQL on 2GB |
| `next/image` optimizer and `sharp` | Spikes of 300MB+ | Pre-optimized images / `unoptimized`, limit `images.minimumCacheTTL`, `MemoryMax` | Image-heavy pages with cold cache |
| Daily full tar of big uploads | I/O wait, slow live site at 03:30 | `nice`/`ionice`, incremental or less frequent uploads backup, size warning | Uploads > ~1GB |
| Per-minute collector enumerating many units/pools | CPU at 1 vCPU | Single `systemctl show` for all app units; FPM status polled less often | 10+ units |
| Laravel `queue:work` without recycle | Slowly growing RSS | `--max-time`, `--max-jobs`, `MemoryMax` | Days of uptime |
| Release retention x big artifacts | Disk full | `keep_releases=3`, preflight disk | A handful of deploys per app |

## Security Mistakes

| Mistake | Risk | Prevention |
|---------|------|------------|
| Root running repo-controlled code (composer scripts, npm scripts, artisan) | Full compromise via supply chain | Run as app user in a limited transient unit (Pitfall 3) |
| Root `chown`/`chmod`/extract following symlinks in app-writable dirs | Local privilege escalation to root | `--no-dereference`, staging extract, `tar --no-same-owner`, no recursive root ops on app-writable trees |
| `.env`, `.git`, `composer.json`, `wp-config.php` reachable by HTTP | Credential disclosure | Docroot = `public/`, nginx deny rules, config outside docroot |
| PHP execution in uploads / path-info | Web shell | deny rule + `try_files $uri =404` + `cgi.fix_pathinfo=0` |
| Node/SSR bound to 0.0.0.0 on 810x | Bypass of nginx rate limits/TLS, exposure | Bind 127.0.0.1 / unix socket, verify after start, ufw default deny |
| `APP_DEBUG=true` or stack traces in production | Secret leak | Wizard default false; deploy check greps `.env` |
| Secrets in the artifact (Next standalone copies `.env*`) | Leak via artifact/log | Exclude `.env*`; inject runtime env on the VPS only |
| Backups containing `.env`/`wp-config.php` pulled unprotected | Secret leak on local disk | 0600, optional encryption, document |
| Host key TOFU for additional servers | MITM on first connect | Fingerprint confirmation step, hard stop on change |
| PHP-FPM sockets with wrong ownership/mode (0666) | Other local users run another app's PHP | `listen.mode=0660`, owner/group www-data; pool user per app |
| FPM pool without `open_basedir`/`disable_functions` | Cross-app file reads | per-pool `php_admin_value[open_basedir]` incl. real paths; relax `disable_functions` only for WordPress if needed |
| Unvalidated wizard input rendered into unit/nginx/pool files | Root-level config injection | Authoritative validation in `vpsctl`, strict encoders (Pitfall 16) |

## UX Pitfalls

| Pitfall | User Impact | Better Approach |
|---------|-------------|-----------------|
| Wizard asks for 20 fields, many type-irrelevant | Abandoned or wrong choices | Per-type defaults, 4-6 questions, an "advanced" disclosure; JSON stays under advanced |
| Env UI does not say "needs rebuild" for `NEXT_PUBLIC_*` | "My change did nothing" | Label by class (build-time vs runtime), "Apply" triggers the right action |
| No dry-run/preview of what will be created | Surprise resources | "Will create" list: user, dirs, DB, vhost, pool, unit, timer, ports, memory budget |
| TLS failure blocks app creation | Owner stuck waiting on DNS | Create over HTTP, "Enable HTTPS" later with DNS check results (found vs expected) |
| Rollback UI implies DB rollback | Data loss misunderstanding | Explicit "code only" labelling and a separate "restore DB snapshot" action |
| Server switcher without strong visual identity | Wrong-server actions | Persistent server name + environment colour in header and in every confirm dialog |
| Long jobs (migrate, backup) with no streamed log | Owner assumes hang | Job tray with live tail (existing) and the failing command highlighted |
| Error messages in raw agent text | Cannot act | Map known failures (DNS, port busy, memory preflight, nginx -t) to Vietnamese messages with the next action |

## "Looks Done But Isn't" Checklist

- [ ] **Laravel deploy:** often missing the queue worker restart after swap, or `storage:link` per release. Verify: deploy two releases, check worker start time > swap time and an uploaded file survives.
- [ ] **Laravel scheduler:** often runs from two places. Verify: `systemctl list-timers`, `crontab -l -u <app>`, `/etc/cron.d`, process list; run a task that logs once per minute and count.
- [ ] **PHP symlink deploy:** often serves old code. Verify: two releases printing different strings; request immediately after swap; no FPM restart involved.
- [ ] **Next/Nuxt deploy:** often missing static/public. Verify: `curl` a `/_next/static/...` asset and `/favicon.ico` through nginx after activation; reload a page opened before the deploy.
- [ ] **`NEXT_PUBLIC_*` change:** often only restarts. Verify: changing a public var triggers a rebuild workflow and the new value appears in the HTML.
- [ ] **Worker app (no HTTP):** often "healthy" because the unit is active. Verify: crash loop test (exit 1 after 1s) must fail the deploy and alert.
- [ ] **nginx change:** often `-t` only. Verify: inject a vhost with a missing cert and confirm sites-enabled returns to a clean tree and the live site was never reloaded to a bad state.
- [ ] **php-fpm pool:** often no `-t` before reload. Verify: invalid pool is rejected, live pools unaffected.
- [ ] **Certbot:** often works only when DNS is already right. Verify: wizard on a domain with wrong DNS: app created, TLS step shows found vs expected, no certbot call made.
- [ ] **WordPress:** often passes the install and breaks on update. Verify: update a plugin from wp-admin, deploy, plugin still present; uploads survive; wp-cron timer runs; no root-owned files.
- [ ] **Backups:** often only DB. Verify: restore into a scratch app and compare uploads, `.env`, ownership; check size/time on an uploads dir of a few hundred MB.
- [ ] **Wizard:** often validates only in the browser. Verify: submit malformed names/paths/env values directly to `?act=` and to `vpsctl` DRYRUN and expect rejection.
- [ ] **Multi-server:** often works with one server. Verify: two fake servers with the same app name, different agent versions, stale-tab destructive action; no cross-talk in state, backups, known_hosts.
- [ ] **Resource limits:** often written to the unit but not enforced. Verify: `systemctl show -p MemoryMax` on every unit and `php-fpm` pool `pm.max_children` in the effective config.
- [ ] **Live site safety:** verify across all of the above: the existing production site's requests never fail during the test deploys (run a request loop against it during every integration test).

## Recovery Strategies

| Pitfall | Recovery Cost | Recovery Steps |
|---------|---------------|----------------|
| OOM during build | MEDIUM | `journalctl -k` to find the victim; restart MySQL/app; clear failed job; lower job MemoryMax; move build to CI |
| Stale opcache after swap | LOW | `systemctl reload phpX-fpm` (graceful), then fix the nginx `$realpath_root` template |
| Broken config landmine | MEDIUM | Remove the offending file from `sites-enabled`/`pool.d`, `nginx -t`/`php-fpm -t`, reload; add helper rollback |
| Migration failed halfway | HIGH | Restore from pre-migrate snapshot (keep old release active), fix migration, redeploy; cannot rely on code rollback |
| Queue worker on old code | LOW | `systemctl restart <app>-queue`; re-dispatch failed jobs |
| Scheduler double-run | LOW | Remove the duplicate invoker, clear overlap lock (`cache:clear` or lock key), verify singleton |
| Root-owned files in storage/uploads | LOW | `chown -hR app:app` on shared dirs (non-following), fix the helper that created them |
| Certbot rate-limited | MEDIUM | Wait out the window; use a different name set only if necessary; fix DNS; meanwhile serve HTTP |
| WordPress lost updates after deploy | HIGH | Restore `wp-content` from backup; switch app to in-place mode |
| Wrong-server destructive action | HIGH | Restore from backup on the affected server; enforce `server_id` in requests afterwards |
| Host key changed | MEDIUM | Verify out-of-band via provider console, then replace the known_hosts entry with explicit confirmation |
| Orphans after partial create | LOW | Run cleanup from the creation journal; verify with inventory |

## Pitfall-to-Phase Mapping

| Pitfall | Prevention Phase | Verification |
|---------|------------------|--------------|
| 1 OOM during build/install | P-Core (+P-SSR, P-Laravel) | Memory-capped job test; deploy while a `stress`-like load runs: MySQL stays alive |
| 2 Opcache stale code | P-Laravel | Two-release marker test, no FPM restart |
| 3 Root runs repo code / ownership | P-Core | DRYRUN test asserts helper used; `find -user root` clean after deploys |
| 4 Bad config landmine | P-Core | Fake-nginx/php-fpm failure injection leaves a clean tree |
| 5 Silent reload failure / duplicate server_name | P-Core, P-Wizard | Post-reload request check; duplicate name rejected |
| 6 Migrations vs blue/green | P-Laravel | Failed migration keeps old release; `--force`; timeout; pre-migrate snapshot present |
| 7 Queue workers old code | P-Laravel | Worker start time after swap, job from old class rejected gracefully |
| 8 Scheduler double-run | P-Laravel | Exactly one timer, count executions |
| 9 Laravel storage/permissions/layout | P-Laravel | Upload survives deploy/rollback; log writable by app user; docroot check |
| 10 FPM pool sizing | P-Laravel, P-PHP | Budget calculation shown; load test does not push swap |
| 11 Next standalone/static/env | P-SSR | Static asset 200 after deploy; public env change triggers rebuild; bound address 127.0.0.1 |
| 12 Blue/green for workers, ports, memory | P-Core, P-Node | Worker overlap test; port allocator test; memory preflight refusal |
| 13 Certbot/DNS/rate limits | P-Wizard | Wrong-DNS scenario; staging dry-run only in tests |
| 14 WordPress model | P-PHP | Plugin update survives deploy; wp-cron timer; no root-owned files |
| 15 Backups of uploads/state | P-Laravel, P-PHP, P-Core | Restore drill on scratch app per type; size warning |
| 16 Wizard validation | P-Core (validate cmd), P-Wizard | Malformed-input test suite on `vpsctl` and `?act=`; failure injected at each create step |
| 17 SSH host key / multi-server | P-Core (server_id, handshake), P-Multi | Two-server fake-ssh test; key change blocks; stale-tab action rejected |
| 18 CI vs VPS runtime mismatch | P-Node, P-SSR, P-Laravel | Generated workflow pins runner and versions from spec |
| 19 Disk growth | P-Core | Prune test, preflight refusal |
| 20 Health checks | P-Node, P-SSR, P-Laravel | Broken-app fixture fails health, good one passes |
| 21 Node process management | P-Node | Crash-loop alert; SIGTERM graceful stop test |
| 22 Proxy details | P-Node, P-SSR | Websocket/forwarded headers smoke test |
| 23 PHP nginx details | P-Laravel, P-PHP | Path-info and dotfile request tests |
| 24 Concurrency/locks | P-Core | Parallel deploy test |
| 25 Monitoring of roles | P-Node, P-Laravel | Kill worker -> alert within threshold |

## Sources

- [V] PHP's OPcache and Symlink-based Deploys: https://ma.ttias.be/php-opcache-and-symlink-based-deploys/ (opcache keyed on resolved path; `$realpath_root` fix) — HIGH/MEDIUM
- [V] Deployer docs, "avoid php fpm reloading": https://deployer.org/docs/8.x/avoid-php-fpm-reloading — MEDIUM
- [V] TYPO3 issue 99355 (opcache.revalidate_path / symlink deploys): https://forge.typo3.org/issues/99355 — MEDIUM
- [V] PHP manual, OPcache configuration (`opcache.revalidate_path` default 0, INI scope): https://www.php.net/manual/en/opcache.configuration.php — HIGH (note one third-party source claims a different default; verify with `php -i` on the VPS)
- [V] Next.js docs, `output: 'standalone'` (public and .next/static not copied; env handling; `.env` copied into standalone): https://nextjs.org/docs/app/api-reference/config/next-config-js/output — HIGH
- [V] Pantheon standalone output notes (NEXT_PUBLIC inlined at build time): https://docs.pantheon.io/nextjs/standalone-output — MEDIUM
- [V] Let's Encrypt rate limits (failed validation, duplicate certificate, staging environment): https://letsencrypt.org/docs/rate-limits/ — HIGH (exact numbers change; read the page when implementing)
- [V] Laravel scheduler/queue operational reports: Laravel News "scheduler multiple servers" https://laravel-news.com/laravel-scheduler-multiple-servers, Laravel Forge queue docs https://laravel.com/forge/docs/sites/queues, Laracasts threads on duplicate scheduler runs and `queue:restart` reliability — MEDIUM
- [E] PHP-FPM `ondemand` sizing, per-pool user isolation, `open_basedir` real-path behaviour, systemd `EnvironmentFile`/`%` specifier handling, `needrestart` behaviour on Ubuntu 22.04, WordPress in-place update model and `DISABLE_WP_CRON` pattern, glibc/runner pinning: established practice, LOW-MEDIUM individually; each is flagged in the pitfall text as something to verify on the actual VPS during the relevant phase
- Project inputs: `.planning/PROJECT.md`, `.planning/codebase/CONCERNS.md` (fragile blue/green vhost switching, no `vpsctl` activation tests, TOFU host keys, chown/chmod review, backup offsite gap, unpinned GitHub Actions)

---
*Pitfalls research for: multi-runtime app hosting (Laravel, Node API/worker, Node SSR, PHP/WordPress) + create-app wizard + multi-server in a self-built panel on a 2GB nginx/systemd VPS*
*Researched: 2026-12-12*
