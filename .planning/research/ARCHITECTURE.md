# Architecture Research

**Domain:** Extending a self-hosted, SSH-driven deploy panel (PHP dashboard + allowlisted root Python agent) from "static + Python" apps to Laravel, Node API/worker, Node SSR and plain PHP/WordPress on 2-3 small VPS.
**Researched:** 2026-12-12
**Confidence:** MEDIUM-HIGH. The description of the existing code is HIGH (read directly in `vps/agent/vpsctl`, line numbers below are for vpsctl 0.8.2). The target design is MEDIUM (reasoned from that code plus official Next.js and Laravel docs; nothing has been run against a real PHP/Node app on the VPS yet). Items tagged [VERIFY] need a spike in the phase that builds them.

## Executive decisions (read this first)

1. **Introduce a runtime-driver seam inside `vpsctl`, not new top-level code paths.** Today "type" is implicit: `s["python"]` / `s["static"]` branches appear in ~14 places (prepare, activate, init, render_vhost, render_unit, app_summary, site_probe, health, collect, power, restore, delete, logs, pydiff). Every new app type would add another `if` to each. Replace them with one `driver_for(spec)` lookup and a fixed driver contract (below).
2. **Drivers describe *components*, not "types".** An app = optional `web` component + zero or more `workers[]` (no port) + zero or more `schedule[]` (systemd timers) + `hooks`. Laravel = php web + queue worker + scheduler timer + migrate hook. WordPress = php web + optional wp-cron timer. Node worker-only = workers[] with no web (no domain, no vhost). This is what the Active list actually needs; a flat "type" enum does not express it.
3. **"Preset" is not "driver".** Drivers are mechanics (`python`, `node`, `php`, `static`). Presets (laravel, wordpress, nextjs, nuxt, express, worker) are *spec templates* (defaults + wizard field list) living in the agent and returned to the dashboard. Only 4 drivers are needed to cover 6+ presets.
4. **PHP uses root-swap, not symlink-swap and not port-swap.** The existing static-site activation already points the nginx vhost `root` at `releases/<rel>/...` and does `nginx -t && reload`. PHP is that same mechanism plus a `fastcgi_pass` location. No `current` symlink in the request path, so no opcache stale-path problem, and rollback reuses the existing vhost-backup undo list.
5. **PHP-FPM: one pool file per app inside the distro `phpX.Y-fpm` master (unix socket, per-app user, `pm=ondemand`).** Lowest RAM, reuses `job_php_install`/`job_php_tune`. Known cost: pool workers live in the php-fpm cgroup, so per-app cgroup memory accounting and `MemoryMax` are not available for PHP apps; bound memory with `pm.max_children * memory_limit` and sample by uid. A per-app php-fpm master (own unit in `app-<n>.slice`) is the documented escape hatch; it is local to the PHP driver. Confidence MEDIUM [VERIFY with a RAM measurement].
6. **Workers and timers are singleton units pointed at `current/`, restarted after the web switch.** Blue/green per release doubles RSS and double-consumes queues. A port-less worker cannot be health-checked over HTTP, so the check is "still active after N seconds and `NRestarts` unchanged". Because `current/` becomes load-bearing (today it is informational only), the symlink flip must move inside the activation transaction and be undoable.
7. **Spec schema v2 with lazy in-memory upgrade.** Add `"schema": 2`, `runtime`, `workers`, `schedule`, `hooks`, `shared_dirs`. All reads go through one `load_spec()` that upgrades v1 on the fly (no file rewrite until the next `app-save`, one-time `.v1.bak` copy then). Refuse to *mutate* a spec whose `schema` is higher than the agent supports.
8. **Validation lives only in the agent; the wizard is a thin renderer.** Agent exposes `app-presets` (field descriptors + per-server capabilities) and `app-validate` (dry run, returns normalized spec, field-addressed errors, warnings, and a "will create" plan). Dashboard PHP stays type-agnostic (the generic `?act=job` and `?act=app-save` already are).
9. **Split `vpsctl` into a package shipped as a zipapp.** Verified in this research: a zipapp with shebang `#!/usr/bin/python3 -I` runs under `-I` (isolated mode, no script-dir on `sys.path`) with stdlib only, so the sudoers path, single-file install and `-I` hardening are all preserved. [HIGH, tested with Python 3.10.12.]
10. **Multi-server = capability and version negotiation, not fleet features.** The real 2-3 server problem is version skew (server A on agent 0.9, server B on 0.8) and per-server runtime availability (PHP versions, Node majors, composer). Dashboard asks each agent `version`/`runtimes`, gates the wizard accordingly, and captures the server id at the start of every client-side chain (it does not today; see the Multi-server section).

## What exists today (verified)

| Area | Current behavior | Where | Implication for new types |
|------|------------------|-------|---------------------------|
| Command surface | `COMMANDS` table + `JOB_KINDS`/`JOB_FUNCS`; jobs run in `systemd-run` unit `vpsctl-job-<id>`, `RuntimeMaxSec=3600`; per-app mutual exclusion for any `app-*` job | 888-921, 3546-3580, 3719 | New types need **no new job kinds** if prepare/activate become driver-dispatched. Per-app lock comes free. |
| Spec | Flat JSON `/var/lib/vpsctl/apps/<app>.json`, no schema field; `app_validate()` rebuilds from a whitelist (unknown keys dropped); `app_spec()` and `all_specs()` read raw JSON (no normalization) | 1368-1465, 1459, 2334 | A spec without new keys will `KeyError` in new code unless reads are normalized. An older agent saving a v2 spec silently strips v2 keys. |
| Runtime model | Exactly one optional `python` block + one optional `static`; `proxy` locations route to python; `ports` pair assigned for **every** app (even static) | 1400-1456 | Pair of ports is already there for PHP canary use; `python` block shape is the template for `node`/`php` blocks. |
| Domain | Mandatory; 20 direct `s["domain"]` uses (vhost, certs, probes, health, alerts, duplicate-domain check) | 1377, 1516-1536, 2204, 2385, 2534 | Worker-only apps need `domain` optional and a `has_web(s)` guard on all 20 sites. |
| Activate | One 140-line function: free-port selection, start `app-<n>@<rel>`, `wait_health`, render vhost, backup+`nginx -t`+reload, before/after `site_probe` compare, `undo` list rollback, flip `current` **last**, defer-stop old unit 30 s, prune releases | 2054-2192 | The `undo` list is the seed of a general activation transaction. `current` is not used by nginx today (vhost root = `releases/<rel>`). |
| Unit | Template `app-<n>@.service`, instance = release, `Slice=app-<n>.slice` (implicit slice), `MemoryMax` per service, rewritten on every activate | 1579-1599, 2089 | Template is shared by all instances: a render change applies to a rollback target on its next restart. Fine for process apps; do not copy the pattern for workers. |
| Shared data | `shared` = list of **files**; init creates empty files; prepare symlinks `release/<p>` -> `shared/<p>`; `.env*` chmod 600; `shared/` mode 0750 | 1847-1896, 1973-1983 | Directories (`storage/`, `wp-content/uploads`) are unsupported: init would create an empty *file*. Need `shared_dirs` with seed-from-release semantics. |
| Backup/restore | Tars every regular file under `shared/` (symlinks skipped), restore copies file by file; restore stops only the `python` unit | 2953-3150 | `storage/` (logs, cache, sessions) and WP uploads will bloat backups: need per-app exclude globs and a size guard. Restore needs driver `quiesce/resume`. |
| Orchestration | Deploy chain is orchestrated **in the browser** (`deployChain`: `app-prepare` -> local build -> `app-upload` -> `app-activate`) and **again in the agent** for CI (`job_app_ci_deploy`) | `apps.js` 255-290; vpsctl 3519-3539 | Type-specific logic must stay inside agent prepare/activate so both orchestrators stay type-agnostic. |
| Artifact install | `install_static`: reads up to 300 MB **into memory**, requires `index.html`, extracts to `releases/<rel>/<static>` | 1726-1771, 1722 | Generalize to `install_artifact` and stream to disk (2 GB box). SSR needs a different completeness check. |
| Server list | `~/.vpsportal/servers.json`; every request carries `id=<server>`; stateless PHP; per-server status cache | `lib/bootstrap.php` 82-158 | Already per-server clean. Gaps are agent skew and JS-side server capture. |
| Tests | 114 PHP checks run real vpsctl in DRYRUN via `fake-ssh`; **no test of activate/prepare/render output** | `tests/unit.php`, CONCERNS.md | Refactoring root-level deploy code without golden tests is the main risk to the Core Value. |
| PHP | `php-install`/`php-ext`/`php-tune` jobs exist (ondrej PPA, FPM+CLI, `pm=ondemand`, `max_children=6`, opcache 64M). No composer, no per-app pools | 1026-1055 | PHP prerequisites mostly exist; composer and wp-cli installers do not. |
| Node | `node-install <major>` -> `/opt/node/<ver>` + `/opt/node/<major>` symlink, SHA-verified | 1089-1119 | Per-app Node version = `/opt/node/<major>/bin/node` in `ExecStart`; no nvm needed. |

## Target architecture

```
 Browser (https://vps.localhost)                                     workstation (local only)
 ┌───────────────────────────────────────────────────────────────┐
 │ wizard.js  (renders field descriptors, no type knowledge)       │
 │ apps.js / apppage.js (deploy chain: prepare -> [local build ->  │
 │          upload] -> activate; server id captured at start)      │
 └──────────────┬────────────────────────────────────────────────┘
                │ ?part=app-presets | ?act=app-validate | app-save | job
 ┌──────────────▼────────────────────────────────────────────────┐
 │ index.php + lib/transport.php  (type-agnostic: validates only   │
 │ server id / app name / release id / arg regex, then forwards)   │
 └──────────────┬────────────────────────────────────────────────┘
                │ ssh panel@srv  sudo -n /usr/local/bin/vpsctl <cmd>   (one connection pool per server)
 ┌──────────────▼────────────────────────────────────────────────┐   VPS (root, Python 3.10 stdlib, zipapp)
 │ CLI layer: COMMANDS / JOB_KINDS (unchanged contract, JSON out)  │
 │ ├─ spec/       load_spec(), upgrade chain, validate(), presets  │
 │ ├─ lifecycle/  init, prepare, activate (transaction), rollback, │
 │ │              power, delete, backup hooks                      │
 │ ├─ drivers/    static  process(python|node)  php               │
 │ │              contract: validate/preflight/prepare/start/…     │
 │ ├─ render/     vhost.py, unit.py, timer.py, fpm_pool.py         │
 │ ├─ platform/   run/sh/as_user, systemd, nginx(-t, reload),      │
 │ │              fpm(-t, reload), jobs, state files               │
 │ └─ monitor/ backup/ ci/ db/  (existing, now driver-aware)       │
 └──────────────┬────────────────────────────────────────────────┘
                │
 /var/lib/vpsctl/apps/<app>.json (+ .state.json)   /srv/apps/<app>/{repo.git,releases,shared,run,tmp,current}
 nginx vhost vpsportal-<app>.conf    php pool /etc/php/<v>/fpm/pool.d/app-<app>.conf
 systemd: app-<app>@<rel>.service (web process, blue/green)
          app-<app>-<worker>.service (singleton)   app-<app>-<job>.{timer,service}
```

### Component boundaries

| Component | Owns | Must NOT do | Talks to |
|-----------|------|-------------|----------|
| Dashboard PHP (`index.php`, `transport.php`) | Server list, SSH transport, CSRF/host checks, forwarding validated argv/stdin | Know any app type, build per-type argv, parse specs beyond `repo`/`build` for the local build step | Agent only, via `vpsctl()` |
| Dashboard JS | Rendering, polling, chain sequencing, per-server UI state | Hold validation rules (no third copy of the spec rules; today `TEMPLATE` in `apps.js` is a second copy) | PHP endpoints |
| Agent spec layer | Schema, upgrade, validate, presets, capability report | Touch the system (`app-save` stays "declaration only", as today) | Filesystem state dir |
| Agent lifecycle layer | The activation transaction, release/shared/user setup, job entry points | Contain per-runtime branches | Drivers, render, platform |
| Driver (`static`, `process`, `php`) | Everything runtime-specific: deps install, unit/pool lifecycle, health, vhost fragments, quiesce for restore | Write the vhost file or reload nginx itself (lifecycle does it so rollback is uniform) | Platform layer |
| Render | Pure functions spec -> text (vhost, unit, timer, pool) | Side effects | none; golden-tested |
| Monitor/backup/CI | Consume `driver.units(spec)` and `driver.health(spec)` | Reference `s["python"]` | Drivers |

**Hard boundary rules**
- Anything that executes a spec-provided string (`cmd`, hooks) runs **as the app user** via `as_user`/systemd `User=`, with argv lists and no shell. Root never executes spec text, so the panel->root trust boundary does not widen with new types. [HIGH, follows existing `RE_CMD` + `ExecStart` design]
- The CI key surface (`ci <app> buildenv|deploy <sha40>`) stays exactly as is and stays type-agnostic.

## Spec schema v2

Keep every v1 key valid; add (all optional unless noted):

```jsonc
{
  "schema": 2,
  "name": "shop", "user": "app-shop",
  "domain": "shop.example.com",        // optional iff no web component
  "aliases": [], "repo": "...", "branch": "main", "keep": 3,
  "runtime": "php",                    // static | python | node | php | none   (v1 upgrade derives it)
  "preset": "laravel",                 // informational: which wizard template produced it
  "health": "/up",
  "php":    { "version": "8.3", "docroot": "public", "front": "laravel",   // laravel | wordpress | plain
              "pool": { "max_children": 3, "memory_limit": "256M", "idle": "20s" },
              "composer": true },
  "node":   { "major": "22", "dir": ".", "install": "npm-ci",              // npm-ci | none (artifact)
              "cmd": "dist/server.js", "port_env": "PORT", "host_env": "HOSTNAME",
              "node_options": "--max-old-space-size=300" },
  "python": { ...unchanged v1 block... },
  "static": "frontend/dist", "spa": true, "proxy": ["/api/"],
  "shared":      [".env"],             // files (unchanged semantics)
  "shared_dirs": ["storage", "bootstrap/cache"],   // NEW: dirs, seeded from the release on first prepare
  "workers":  [ { "name": "queue", "cmd": "artisan queue:work --sleep=3 --tries=3 --max-time=3600",
                  "memory_max": "200M", "stop_timeout": 60 } ],
  "schedule": [ { "name": "scheduler", "cmd": "artisan schedule:run", "on_calendar": "minutely", "memory_max": "200M" } ],
  "hooks": { "prepare": [ ["composer","install","--no-dev","--optimize-autoloader","--no-interaction"] ],
             "pre_activate": [ ["php","artisan","migrate","--force"], ["php","artisan","optimize"] ],
             "post_activate": [] },
  "migrate": "backup-first",           // backup-first | auto | manual
  "backup": { "exclude": ["storage/logs/**", "storage/framework/**"], "max_mb": 1024 },
  "build": { ...unchanged..., "where": "local|ci|vps" },
  "memory_max": "400M", "databases": [...], "adopt": {...}, "ports": [8100, 8101]
}
```

Rules:
- `hooks.*` are **argv arrays**; first element must be in an allowlist (`php`, `composer`, `npm`, `node`, `wp`, `python`), later elements pass an `RE_CMD`-style regex. Presets ship the Laravel/WP hook lists so users rarely edit them.
- `workers[].cmd` / `schedule[].cmd` are "arguments for the runtime binary of this app" (like `python.cmd` today), expanded to `ExecStart=<runtime bin> <cmd>`.
- No `web` => `domain` optional, no vhost, no SSL, no `site_probe`, health = unit state.

### Migration (v1 -> v2)

```python
SPEC_SCHEMA = 2
def spec_upgrade(d):                       # pure, idempotent, in-memory
    v = d.get("schema", 1)
    if v > SPEC_SCHEMA: raise Fail("khai báo schema %d mới hơn vpsctl (%d): cập nhật agent" % (v, SPEC_SCHEMA))
    if v == 1:
        d["runtime"] = "python" if d.get("python") else ("static" if d.get("static") else "none")
        for k, dflt in (("workers", []), ("schedule", []), ("shared_dirs", []), ("hooks", {})): d.setdefault(k, dflt)
        d["schema"] = 2
    return d
def load_spec(name): return spec_upgrade(json.loads(read(...)))   # app_spec(), all_specs(), collect all use this
```
- `app_validate` outputs v2; `app-save` persists v2, first time writing `<app>.json.v1.bak`.
- Add golden test: the current live spec (anonymized fixture of the mailchecker app) loads, upgrades, saves, and renders **byte-identical** vhost/unit to today's.
- Rule for future schema bumps: additive keys only where possible; bump `SPEC_SCHEMA` only when semantics change; keep `upgrade` as a chain `{1: v1_to_v2, 2: v2_to_v3}`.
- Downgrade risk (older agent strips v2 keys on save): mitigated by the version guard above plus the dashboard refusing to save to a server whose agent reports `schema < spec.schema`.

## Driver contract

Plain classes in `drivers/`, selected by `spec["runtime"]`. All methods receive the *loaded* spec and a `Ctx` (dry-run flag, `say()`, `as_user`, transaction handle).

```python
class Driver:
    runtime = "base"
    fields = []                                   # wizard field descriptors for this runtime
    def validate(self, d, s): ...                 # fill s[self.runtime], raise Fail("...", field="php.version")
    def preflight(self, s):  return []            # [{"missing":"php8.3-fpm","fix_job":["php-install","8.3"]}]
    def init(self, s, ctx): ...                   # dirs, pool dirs, runtimes (uv/composer), tmp/
    def prepare(self, s, rdir, ctx): ...          # deps (uv/npm/composer) as app user, resource-capped
    def stage(self, s, rel, st, tx): -> Stage     # start candidate: free port + unit, or write pool + canary listener
    def vhost(self, s, rel, stage) -> VhostParts  # root, upstream block, locations
    def verify(self, s, stage): -> code           # pre-switch health (port health or canary)
    def settle(self, s, rel, st, tx): ...         # after switch: workers restart, timers, defer-stop old
    def units(self, s, st) -> [unit names]        # for status, collect, power, logs, delete
    def quiesce(self, s, st) / resume(...)        # for restore
    def artifact_ok(self, rdir, s) -> bool        # completeness check for CI/local-build tarballs
```

`static` driver = today's static path (no units). `process` driver = today's python path with a pluggable runtime profile: `python` (uv venv, `.venv/bin/python`) and `node` (`/opt/node/<major>/bin/node`, `npm ci`, `NODE_OPTIONS`, `HOSTNAME=127.0.0.1`). `php` driver is new.

Workers/timers are **not** a driver; they are handled once in the lifecycle layer (`components.py`) because they behave the same for every runtime: render a service from `<runtime bin> <cmd>`, singleton at `current/`.

### Mapping of requested app types

| App type | Runtime/preset | Web activation | Extra components | Hooks | Health |
|----------|---------------|----------------|------------------|-------|--------|
| Existing static+python | `python` (+static) | port swap (unchanged) | none | uv install | HTTP via port, then via nginx |
| Node API | `node`, preset `node-api` | port swap (identical to python) | optional worker(s) | `npm ci --omit=dev` (VPS, capped) or artifact | `GET <health>` on candidate port |
| Node worker only | `node`, preset `node-worker` | **none** (no domain/vhost) | `workers[]` | `npm ci` | unit active >= 10 s, `NRestarts` unchanged |
| Node SSR (Next/Nuxt) | `node`, preset `nextjs`/`nuxt` | port swap | none | none on VPS (artifact built local/CI) | `GET /` or `/api/health` on candidate port |
| Plain PHP | `php`, preset `php` | **root swap** + fastcgi | optional cron timer | none | canary listener on loopback port |
| Laravel | `php`, preset `laravel` | root swap + fastcgi, `front=laravel` | queue worker, scheduler timer | composer install; pre-activate `migrate --force`, `optimize`; `storage:link` | `/up` on canary |
| WordPress | `php`, preset `wordpress` | root swap, `front=wordpress` | optional `wp cron event run --due-now` timer | none | `/` or `/wp-login.php` on canary |

## Activation as a transaction

Generalize the existing `undo` list into an object so each step registers its inverse. Order for a release `R` replacing `P`:

```
 1  preflight        driver.preflight() (runtime present? pool dir? composer?)             -> abort, nothing changed
 2  stage            driver.stage(): process = start unit on free port;  php = write pool (+ php-fpm -t, reload only if pool changed)
                     and add canary `server{listen 127.0.0.1:<free port of pair>}` for R
 3  pre_activate     hooks.pre_activate as app user against R (migrate after make_backup(pre=True) when migrate=backup-first)
 4  verify           driver.verify(): wait_health on candidate port / canary. FAIL -> stop candidate, nothing switched.
 5  switch           render vhost(R) -> backup -> nginx -t -> reload; before/after site_probe compare   (existing logic)
                     undo: restore vhost backup + reload
 6  flip current     symlink swap (atomic rename)        undo: flip back
 7  settle           workers: restart singleton units (they resolve current/); timers: (re)write + enable;
                     liveness: active >= 10 s and NRestarts unchanged.  FAIL -> run undo stack (steps 6, 5), restart workers on P
 8  commit           state.json (active, previous, history), defer_stop(P unit) after 30 s, prune releases
```
Notes:
- Steps 5-6 today are ordered "nginx first, `current` last"; keep that order, but `current` moves inside the transaction because workers depend on it.
- Failure in step 7 rolls back the web switch even though web was healthy: a half-new state (new web, old worker or vice versa) is worse than a clean rollback. Rollback = activate-previous using the same function; the previous process unit is still within its 30 s deferred-stop window or is restarted from its release dir.
- **Migrations are not rolled back.** The activation impact dialog must say so; `migrate: backup-first` takes a `-pre` backup (existing `make_backup(pre=True)`) so the owner can restore. Expand/contract discipline is the app's responsibility. [HIGH: inherent]
- Dry-run (`VPSCTL_DRYRUN`) must walk the same code so golden logs cover it.
- Heavy hooks (composer, npm ci) run inside the job unit with `MemoryMax`, `CPUWeight`, `Nice`, `IOWeight` and a single global "heavy" lock (generalize the `apt` flag in `JOB_KINDS`): a deploy must never OOM live sites on 2 GB. Today the job unit has only `RuntimeMaxSec`.

### Per-type specifics

**Process (python, node)**: unchanged flow. Node adds: `ExecStart=/opt/node/<major>/bin/node <cmd>`, `Environment=NODE_ENV=production NODE_OPTIONS=--max-old-space-size=<~75% MemoryMax>`, bind to loopback. Next.js standalone reads `PORT` and `HOSTNAME` and binds all interfaces unless `HOSTNAME` is set, so always set the host env to `127.0.0.1` [HIGH, Next.js docs]. Blue/green overlap doubles RSS for ~30 s; an SSR app at 250 MB peaks at 500 MB transient: cap by `MemoryMax`.

**PHP**: nginx root = `releases/<rel>/<docroot>`; `fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name` (also what the Laravel docs use [HIGH]); no php-fpm reload on code deploy (path-keyed opcache entries differ per release; old entries age out); reload only when the pool file changes, guarded by `php-fpm<v> -t` and a pool-file backup, exactly like `nginx -t`. Canary: temporary loopback `server` block on the unused port of the app's pair, torn down in the next render; gives a *pre-switch* health check equivalent to the Node port check [MEDIUM, own design, [VERIFY]].

**Laravel hooks** (preset): `composer install --no-dev -o --no-interaction` (prepare), `php artisan storage:link` (prepare, creates `public/storage` -> `shared/storage/app/public`), `migrate --force` + `optimize` (pre-activate; `optimize` runs config/route/view/event caches [Laravel docs HIGH]). `bootstrap/cache` and `storage` must be writable by the app user [HIGH, docs]: both are `shared_dirs`. Queue worker: `queue:work --max-time=3600` + `Restart=always` + `TimeoutStopSec=60` so SIGTERM lets the current job finish; restarting after the switch picks up new code via `WorkingDirectory=.../current`. Scheduler: timer `OnCalendar=minutely`, `AccuracySec=1s`, oneshot `schedule:run` (idle cost zero, no persistent 50-100 MB `schedule:work`).

**WordPress**: same release+shared model with `shared = [wp-config.php]`, `shared_dirs = [wp-content/uploads]` (+ `languages` if used). Core/plugin updates from wp-admin write into the release dir and are lost on next deploy: preset sets `DISALLOW_FILE_MODS`-style guidance and documents "plugins/themes come from git". A true mutable in-place mode (`release_model: "in_place"`, single dir, no blue/green) is a later option; it changes backup/rollback semantics so it is a research-flagged decision, not a v1 default. [MEDIUM]

## Filesystem, users, permissions

```
/srv/apps/<app>/  (755, root)  repo.git  releases/<rel>  current -> releases/<rel>
                  shared/ (0751 for php; 0750 otherwise)  run/  tmp/ (php: upload_tmp_dir, sys_temp_dir, sessions)  .cache/
```
- One Linux user per app (exists today: `app-<name>`). PHP pool `user/group = app-<name>`, `listen = /run/php/app-<name>.sock`, `listen.owner/group = www-data`, mode 0660.
- nginx (`www-data`) must read `public/` and user-uploaded public files. With `shared/` at 0750 owned by the app user, nginx cannot traverse to `storage/app/public` or `wp-content/uploads`. Use 0751 on `shared/` for PHP apps (traverse-only), keep secret files at 0600, make served subdirs 0755/0644. Alternative (add `www-data` to each app group) works but touches nginx process groups; avoid. [MEDIUM, [VERIFY] on first PHP app]
- `open_basedir=/srv/apps/<app>/:/tmp/` style confinement plus `php_admin_value[error_log]`, `request_terminate_timeout=60s`, `pm=ondemand`, `max_children` 2-3 per app on this box.
- Hardening later (not v1): release tree owned by root and read-only to the app, writable only under `shared_dirs` + `tmp`. Conflicts with WordPress self-update, so make it a per-preset flag.

## Data flow

### Create-app wizard -> agent validation
```
 pick server ──> GET ?part=app-presets&id=<srv>          agent: presets + runtimes{php:[8.3], node:[22], composer, uv} + schema + version
 pick preset ──> render fields from descriptors (domain, repo, php/node version, DB yes/no, worker yes/no…)
 each change ──> POST ?act=app-validate {spec}            agent: normalized spec | {ok:false,error,field} | warnings[] | plan[]
                                                          plan = "will create: user app-x, pool app-x.sock, ports 8100/8101, units …"
 confirm     ──> POST ?act=app-save {spec}                declaration only (unchanged)
             ──> job app-init                             preflight -> user, dirs, deploy key, shared files/dirs, runtimes
             ──> deploy chain (prepare -> [build -> upload] -> activate)
 "Advanced"  ──> JSON editor on the same spec, same app-validate path
```
Missing runtimes surface as `preflight` results with a `fix_job` (existing `php-install 8.3`, `node-install 22`, new `composer-install`) and a one-click button; save is not blocked (warning), init is (fail early with the fix).

### Deploy (manual, with local build) and push-to-deploy (CI)
Unchanged shape; only the artifact check and activation internals become driver-based. To remove the browser-as-orchestrator weakness for types that need no local build (PHP, Node API), add an agent job `app-deploy <app> [ref]` = prepare + activate in one job, so closing the tab cannot leave a prepared-but-unactivated release. The local-build path keeps the chain (it needs the workstation).

### Status / monitoring
`collect` replaces `a.get("python") and rel` with `driver.units(spec, state)` (web unit + worker units + timer services). New alert conditions: worker unit failed or restart-looping, timer's last run failed. Per-app memory: cgroup slice for process/worker units; for PHP-pool apps sample RSS by uid from `/proc` once per minute (cheap) and report as `mem` so the existing chart works.

## Multi-server (2-3 machines)

| Concern | Design |
|---------|--------|
| Agent version skew | `version` returns `{version, schema, drivers[], presets[]}`. Dashboard stores it per server (status cache) and: hides presets the agent lacks, shows "agent cũ: cập nhật" with the `install-remote.sh <host>` command, refuses `app-save` when `spec.schema > agent.schema`. Dashboard carries an `AGENT_MIN` constant. No agent self-update over the SSH channel (it would be a root code-upload surface). |
| Per-server runtimes | `runtimes` command (PHP versions with FPM, Node majors, composer, wp-cli, uv) cached with status; wizard version dropdowns come from it. |
| Per-server identity of everything | Ports pair, users, socket paths, domains, CI keys, backups are per server and need no global registry. App name uniqueness is per server. |
| Server id capture | `deployChain` and `vpsJob` read `ctx.cur()` lazily at each step (`apps.js` 248-290). Switching the sidebar server mid-chain sends later steps to the other server. Capture `const srv = ctx.cur()` once at chain start and pass it explicitly; tray entries store `{srv, job}`. Also make the job tray polling per-server. [HIGH, read in code] |
| Stale responses | `fetchApps` already drops stale responses (`id !== ctx.cur()`); apply the same guard in the wizard's async validate calls and in `app-presets`. |
| Out of scope (keep) | Cross-server cloning, global app list, fleet alerts. A cheap in-scope nicety later: "start wizard from an existing app's spec" (copy JSON, new domain). |

## Recommended structure

```
vps/agent/
  src/vpsctl/            __main__.py, cli.py (COMMANDS/main), platform.py (run/sh/as_user/read/write_file)
    spec.py   presets.py  lifecycle.py  components.py  transaction.py
    drivers/ static.py process.py php.py
    render/   vhost.py unit.py timer.py fpm_pool.py
    jobs.py  monitor.py  backup.py  ci.py  db.py  host.py   (host = status/inventory/audit/installs, moved verbatim)
  build.sh               python3 -m zipapp ... -p "/usr/bin/python3 -I" -> dist/vpsctl
  tests/                 python3 -m unittest: golden renders, spec upgrade, activation DRY logs
  install-remote.sh      builds then uploads dist/vpsctl (unchanged sudoers path)
vps/dashboard/
  assets/js/wizard.js    field renderer + validate loop        (new)
  lib/                   unchanged (no per-type PHP)
```
Dev/test entry: `python3 -I vps/agent/src` runs the directory form; `fake-ssh` points at it.

## Build order (what must precede what)

| # | Phase | Contents | Why here | Gate to proceed |
|---|-------|----------|----------|-----------------|
| 0 | Clean base | Commit the pending UI work; `vps/agent/vpsctl` is uncommitted-modified today | Refactor needs a clean diff base | `git status` clean |
| A | **Safety net + seam (no behavior change)** | Python golden tests (`render_vhost`, `render_unit`, activate/prepare DRY logs, spec round-trip); `load_spec()` + `spec_upgrade`; replace `s["python"]` branches with `driver_for`; extract `static` + `process(python)`; zipapp split + `build.sh`; `version` returns schema/drivers; `app-validate` + field-addressed `Fail`; capture server id in JS chain | Everything else edits root-level deploy code with no tests today | Existing 114 checks + new goldens green; live `apps`/`app-get` for the Python app identical; one real redeploy of the Python app on a scratch release (owner confirms VPS action) |
| W1 | Wizard shell | `app-presets`, `wizard.js`, JSON-advanced path via same validate, presets for existing types | Wizard exists before types so each type ships with its form | Create a throwaway static+python app from the wizard |
| B | **Components + Node driver** | `node` runtime profile, `shared_dirs`, `workers[]`, `schedule[]` timers, domain-optional/no-web apps, worker liveness check, collector/alert integration, heavy-job lock + job resource caps, `install_artifact` streaming | Closest to existing code (Node API = python with another binary) and it builds, with the simplest consumer, the no-port component machinery Laravel needs | Sample Node API blue/green deploy incl. failed-health keeps old; sample worker-only app; timer fires |
| C | **PHP driver (plain PHP)** | Pool render + `php-fpm -t` guarded reload, per-app user/socket, `tmp/`, root-swap vhost, canary listener, 0751 `shared/`, `app-logs` php kind, RAM sampling by uid, restore quiesce | New nginx + shared php-fpm master blast radius; do it on plain PHP before framework logic | Two sample PHP apps on different PHP versions; bad pool file does not break the other app; RAM measured |
| D | **Laravel preset** | `composer-install` job, hooks, `storage:link`, `shared_dirs`, migrate backup-first, queue worker, scheduler timer, `/up` health, backup excludes | Pure composition of B + C | Sample Laravel app: deploy, rollback, queue job runs after deploy on new code, scheduler runs |
| E | **Node SSR preset** | Artifact completeness check for standalone output, copy `public` + `.next/static` into the artifact, `HOSTNAME`/`PORT`, CI workflow generator for Node build | Small after B; can swap with D if an SSR app is needed first | Sample Next standalone app, blue/green, no secrets in artifact |
| F | **WordPress preset** | wp-cli installer + `wp` as app user, uploads dir, wp-cron timer, `DISALLOW_FILE_MODS` guidance, upload-dir PHP denial, backup size guard | Highest mutable-state risk, lowest need for new mechanics | Sample WP site: deploy, restore, uploads survive deploy |
| G | UX pass + multi-server hardening | Agent-version banner, capability gating, remaining hard-to-use spots | Informed by real use of A-F | n/a |

Research flags: **C** (shared master vs per-app master, canary design, 0751 vs group permissions, opcache behavior: needs a spike), **D** (migration safety, backup size/pull time for `storage/`), **F** (mutable-vs-immutable model decision), **E** (static asset skew across blue/green: clients holding the old HTML request old `_next/static/*` hashes after the switch; mitigation options are serving previous release assets as fallback or accepting a short skew window). **A, B, W1** follow established patterns in this codebase.

## Patterns to follow

1. **Golden render tests**: render functions are pure and diffed against checked-in expected text (`vhost`, `unit`, `timer`, `pool`). Cheapest guard for a root-level generator.
2. **Declare, then converge**: `app-save` writes only declaration; `init`/`prepare`/`activate` converge the system and are idempotent (existing style).
3. **Guarded reload for every shared daemon**: `nginx -t` and `php-fpm<v> -t` before reload, file backup + restore on failure, never `restart` a shared daemon.
4. **Candidate -> verify -> switch -> settle -> commit**, with every step pushing an undo.
5. **Capability negotiation** instead of hard-coding what a server can run.

## Anti-patterns to avoid

- **Per-type branches scattered through lifecycle code** (`if s["python"] … elif s["php"]`). It is the current state and the thing to remove.
- **Blue/green for workers**: double RAM, double queue consumption; use singleton + restart + liveness.
- **`current` symlink as nginx root for PHP**: needs `$realpath_root` plus opcache revalidation tuning; root-swap avoids it.
- **A `php-fpm reload` per deploy**: flushes opcache for every PHP app on the box and cold-starts all pools.
- **Browser-only deploy orchestration for types that don't need the workstation** (tab close leaves half-deployed state).
- **A third copy of spec rules in JS** (wizard field validation). Descriptors from the agent, validation in the agent.
- **Reading an artifact fully into memory** (300 MB `read()` on a 2 GB box); stream to a file in `/var/lib/vpsctl/ci`.
- **Putting secrets into build artifacts**: Next standalone copies `.env`/`.env.production` into its output [HIGH, Next.js docs]; keep only non-secret defaults there and provide secrets via the unit's `EnvironmentFile` (already how python `env_file` works). `app-buildenv` already blocks secret-like names.
- **Agent self-update through the dashboard channel**: would let `panel` write root code; keep `install-remote.sh`.

## Scalability / resource considerations (this is a 2 GB, 1 vCPU box)

| Concern | Budget / approach |
|---------|-------------------|
| Idle cost | php-fpm ondemand pools: 0 workers idle; per-app pool file is free. Process apps: one process each. Timers: zero until fired. |
| PHP | `max_children` 2-3 per app, `memory_limit` 256M => worst case 768M per app: must be consciously budgeted; show a "committed RAM" total in the wizard summary [MEDIUM]. |
| Node | `MemoryMax` + `--max-old-space-size ~ 0.75 * MemoryMax`; blue/green overlap counts double for 30 s. |
| Deploy-time peaks | composer/npm/build capped via job unit `MemoryMax` + `Nice` + global heavy lock; frontends build local/CI. |
| Per-minute `collect` | Already ~85 ms; adding worker units to the existing single `systemctl show` call keeps it flat. Uid RSS sampling for PHP is one `/proc` pass. |
| Backups | `storage/`, uploads: exclude globs + size guard; pulled-to-local copies of GB-sized uploads are a separate risk. |
| Number of apps | 2 GB realistically hosts 3-6 small apps; do not design for more. |

## Integration points

| Boundary | Communication | Notes |
|----------|---------------|-------|
| JS <-> PHP | JSON over `?part=`/`?act=` with CSRF token | Add only `app-presets`, `app-validate`; no per-type endpoints. |
| PHP <-> agent | argv + optional stdin over SSH | `app-validate`/`app-save` take JSON on stdin as today; 200 KB cap. |
| Agent <-> nginx | rendered vhost, `nginx -t`, `reload` | Canary adds a second `server` block bound to 127.0.0.1 during activation only. |
| Agent <-> php-fpm | pool file in `/etc/php/<v>/fpm/pool.d/app-<n>.conf`, `php-fpm<v> -t`, `reload` | Moving an app between PHP versions = remove from old dir, add to new, reload both. Existing `zz-vpsportal.conf` only tunes `[www]`. |
| Agent <-> systemd | template unit (web), singleton services (workers), timer+oneshot (schedule) | All in `Slice=app-<n>.slice`; add an explicit slice file only if a per-app cap is wanted. |
| CI <-> agent | `ci <app> buildenv|deploy <sha>` unchanged | `artifact_ok` per driver replaces the hard `index.html` check. |
| Dashboard <-> workstation build | `build-local.sh` (clone, build, tar) | Needs a Node-build variant for SSR (output = standalone dir incl. `public` + `.next/static`). |

## Open questions

- Shared php-fpm master vs per-app master: decide after measuring idle/peak RSS with 3 pools on the real box [VERIFY].
- Will the owner's WordPress sites be git-managed (releases) or classic mutable? Decides F's model.
- Is `queue:restart`/`reload` semantic preferable to `systemctl restart` for workers? Laravel 12 docs describe an `artisan reload` command for long-running services and say a process monitor must restart them; plain `systemctl restart` with a generous `TimeoutStopSec` is simpler and equivalent here. The queue docs section could not be fully fetched; behavior of SIGTERM/`--max-time` is from general knowledge [LOW until checked].
- Whether `app-deploy` (single agent job) should replace the JS chain for all non-local-build apps, including the existing Python app.

## Sources

- `vps/agent/vpsctl` (vpsctl 0.8.2): spec 1368-1465, vhost/unit render 1532-1599, init/prepare/activate 1842-2192, install_static 1726, backup/restore 2953-3150, delete 3251, CI 3447-3539, job runner 888-921 and 3560, COMMANDS 3719. HIGH.
- `vps/dashboard/assets/js/apps.js` (deploy chain 248-290), `vps/dashboard/index.php` (act handlers), `vps/dashboard/lib/bootstrap.php` (servers). HIGH.
- `.planning/PROJECT.md`, `.planning/codebase/{ARCHITECTURE,STRUCTURE,CONCERNS}.md`. HIGH.
- Next.js docs, `output: 'standalone'` (PORT/HOSTNAME, manual copy of `public` and `.next/static`, `.env` copied into standalone output): https://nextjs.org/docs/app/api-reference/config/next-config-js/output (fetched 2026-12-12). HIGH.
- Laravel 12.x deployment docs (nginx `$realpath_root`, `optimize`, `/up` health route, `bootstrap/cache` + `storage` writable, long-running services reload): https://laravel.com/docs/12.x/deployment (fetched 2026-12-12). HIGH.
- Local experiment: zipapp with shebang `#!/usr/bin/python3 -I` executes correctly under isolated mode on Python 3.10.12. HIGH.
- Design reasoning not externally verified (MEDIUM/LOW): canary listener, 0751 `shared/`, shared-vs-per-app php-fpm master trade-off, worker restart semantics, PHP RSS-by-uid accounting.

---
*Architecture research for: multi-runtime extension of an SSH-driven self-hosted deploy panel*
*Researched: 2026-12-12*
