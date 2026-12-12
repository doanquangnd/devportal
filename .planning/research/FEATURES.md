# Feature Research

**Domain:** Self-hosted server/deploy panel for one admin on 2-3 small VPS (Forge / Ploi / RunCloud / CloudPanel / Vito / Cipi class, no Docker)
**Milestone:** Subsequent milestone on the existing VPS Portal (create-app wizard, 4 new app types, deploy history + live progress, DNS check before SSL, env editing, UX pass, multi-server)
**Researched:** 2026-12-12
**Confidence:** MEDIUM overall. Forge behaviour is HIGH-quality (official docs read directly). RunCloud/CloudPanel/Vito/Cipi are MEDIUM (docs partly read). Ploi is LOW (only marketing pages reachable). FlashPanel docs could not be found (searches returned FASTPANEL, a different product), so no FlashPanel claim is made. Note: the `classify-confidence` seam rates every `websearch`/`webfetch` provider LOW, even with `--verified`; claims below were cross-checked against vendor docs, and the per-claim tags reflect that.

---

## 1. How the reference panels actually work (what the wizard should copy)

### 1.1 "Create site" form, by product

| Product | Fields asked at creation | Source tier |
|---------|--------------------------|-------------|
| **Laravel Forge** | Project type (Laravel, generic PHP, static HTML, Symfony, Statamic, WordPress, phpMyAdmin, Nuxt/Next, custom). Domain (free vanity domain provided). Repository + branch (GitHub/GitLab/Bitbucket picker, or custom SSH URL + manual branch; optional deploy key). Checkbox "install Composer dependencies" (PHP types; also adds `composer install --no-dev --no-interaction --prefer-dist --optimize-autoloader` to the deploy script). **Advanced settings modal:** web directory (default `/public`), PHP version (installed versions only), website isolation (own system user + own PHP-FPM pool; cannot be converted later), push-to-deploy (default on), zero-downtime deployments (default on; **only settable at creation**). WordPress: pick/create a database, installs WP + wp-cli. If a site is created without a repo, none can be added later. | HIGH (official docs) |
| **RunCloud** | App type (One-click CMS e.g. WordPress, Script installer, Git repository, Empty app). Name. System user (existing or new). Domain (test domain or own; www vs non-www preference). SSL method (basic single-domain / advanced with subdomains, Let's Encrypt). Type-specific extras (WordPress admin creds). Optional database (user, password, table prefix; auto-generated if blank). Optional scheduled backup. PHP version. Web application root (default or custom). Node.js is managed under the *server* section, not as an app type. | MEDIUM |
| **CloudPanel** | Per type, very short: PHP (application template e.g. Laravel/WordPress + domain + PHP version); **Node.js: domain + Node version + app port**; Python: domain + Python version + app port; Static: domain only; Reverse proxy: domain + target URL + site user + site password. | MEDIUM |
| **Vito Deploy** | Site types PHP (source-control), Blank PHP (upload), Laravel (PHP subtype), WordPress (form installs it), phpMyAdmin, Node.js (needs `build`/`start` scripts in package.json). Feature matrix: WordPress and phpMyAdmin have **no deployments, no queues, no .env editor**; PHP/Laravel have deployments + queues + SSL + .env. | MEDIUM |
| **Cipi** (Laravel-first, no Docker) | App types Laravel, WordPress, Symfony, Node, custom PHP; inputs: type, Linux user, domain, DB name, repo, PHP version + doc root for custom. Zero-downtime symlink releases, health check before traffic moves, automatic rollback, shared files preserved, push-to-deploy. | MEDIUM |
| **Ploi** | Node.js sites: own port, nginx proxy, process manager (PM2 or Supervisor), start command (default `npm start`), host/port, "restart after deployment". Zero-downtime and per-site env vars appeared as roadmap requests (so were gaps at some point). | LOW |

**Pattern to copy:** the *type* decides which 2-5 fields appear. Everything else is a default behind an "Advanced" disclosure. Forge hides web dir/PHP version/isolation/push-to-deploy/zero-downtime under "Advanced settings"; CloudPanel asks for almost nothing for Node (domain, Node version, port). The wizard should be closer to CloudPanel in field count and Forge in having a type-aware Advanced section.

### 1.2 Deployment history and logs (Forge)

- "Deployments" tab: paginated list showing **what** was deployed (commit hash/author/message), **when**, **how long** it took, and the **full output of the deploy script**. Failed deployments are in the list (they have output but no live release).
- Deployment time limit 10 min (fails automatically).
- Zero-downtime = `releases/` dir + symlink; last 4 kept by default (configurable); failure at any step leaves the previous release serving. Nuxt/Next are *always* zero-downtime (not configurable) because SSR builds/restarts otherwise cause visible downtime.
- Shared paths symlinked into each release (`.env` shared by default, `storage`, SQLite files).
- Deploy trigger metadata exposed to the script: manual vs quick-deploy (webhook) vs redeploy, commit, author, message, release dir.
- Notifications: email on failure by default; Slack, Telegram, Discord, generic webhook on success/failure.
- Optional post-deploy health check (external ping of the site URL; notify if not 2xx).
- **Not offered by Forge:** a live step-by-step progress view (it shows script output); that is an opening for a differentiator.

### 1.3 Laravel-specific panel features (Forge)

Parsed from `composer.lock` to show panels only when the package is present: scheduler toggle (runs every minute with the site's PHP), maintenance mode toggle (`artisan down/up`, optional secret), Horizon daemon, Octane daemon (and "do not combine with zero-downtime"), Reverb, Inertia SSR. Queue workers: created per site, supervised (auto-restart, start on boot), PHP version selectable, restarted after deploy via `queue:restart` (**silently fails if cache driver is `array`**). Env tab: edits the shared `.env` directly; optional "run `config:cache`" and "run `queue:restart`" after saving; encrypted env file key support.

### 1.4 SSL / domains (Forge)

Per-domain certificates, www redirect type (redirect from www / to www / none), catch-all vhost returning 444 for unknown hosts, Let's Encrypt auto-renew, HTTP-01 (domain must resolve to the server, port 80 reachable) vs DNS-01 via CNAME delegation. Forge shows classified Let's Encrypt failure reasons with suggested solutions (blog: "better Let's Encrypt troubleshooting with solutions"). Community failure causes seen repeatedly: wrong/missing A record, DNS not propagated, domain pointing at a different server (e.g. weighted records), subdomain missing a record, `www` alias with no record.

---

## 2. What the create form should ask, per app type (recommended for this project)

Constraints applied: nginx only, no Docker, `vpsctl` stdlib-only Python, per-app Linux user + systemd slice with `MemoryMax`, blue/green on 8100/8101 for HTTP apps, builds happen in GitHub Actions or locally (never on the 2 GB VPS), secrets never leave the VPS.

### 2.0 Common step (all types)

| Field | Default | Notes |
|-------|---------|-------|
| Type | none (explicit choice) | Cards: Static/SPA, Python, Laravel, Node API, Node worker, Node SSR, PHP / WordPress |
| App name | - | Existing `RE_APP`; becomes user `app-<name>`, dir `/srv/apps/<name>` |
| Server | currently selected server | Show server label prominently (multi-server safety) |
| Domain (+ aliases, www handling) | - | Not for Node worker. DNS check runs here (see 3.x) |
| Repository + branch | main | Deploy-key flow already exists (show public key, link to GitHub deploy keys). WordPress: repo optional |
| Memory limit | per-type default | Shows remaining RAM budget on the server |
| Database | none | none / MySQL / PostgreSQL (existing per-app DB feature); WordPress and Laravel default to "create MySQL" |
| Push-to-deploy | off (offer after first successful deploy) | Existing CI-key feature; do not enable before first manual deploy works |
| Review step | - | Lists everything that will be created (user, dirs, unit/pool, vhost, DB) + "Show spec JSON (advanced)" |

### 2.1 Laravel

| Field | Default | Notes |
|-------|---------|-------|
| PHP version | newest installed | Only installed versions selectable; uninstalled shown with "install" link (existing install jobs) |
| Web directory | `public` | Advanced; fixed for Laravel |
| Composer install | on | `--no-dev --no-interaction --prefer-dist --optimize-autoloader`; warn if no `composer.lock` after first fetch |
| Run migrations on deploy | on | `artisan migrate --force`; show rollback caveat (see Pitfalls note in 5) |
| Asset build | CI (Vite) | Reuses GitHub-Actions-builds-VPS-activates model; no `npm` on the VPS |
| Queue worker | off | If on: connection, queue name(s), tries, timeout, max-memory, processes (default 1) |
| Scheduler | off | systemd timer, every minute, as app user |
| Storage link / shared paths | `storage`, `.env` shared; `storage:link` | Fixed by type, shown read-only |
| Isolation | always on | Per-app user + pool; not a toggle (Forge makes it optional; here it is the only mode) |
| PHP-FPM pool | `ondemand`, max_children 3 | Advanced; sized from memory limit |

### 2.2 Node API / worker

| Field | Default | Notes |
|-------|---------|-------|
| Role | HTTP API / Worker (no HTTP) | Worker: no domain, no port, no nginx vhost |
| Node version | newest in `/opt/node` | Installed versions only |
| Install command | `npm ci --omit=dev` (or pnpm/yarn by lockfile) | Allowlisted choices, not free text |
| Build | none, or CI build with `build` script | Artifact uploaded like static builds |
| Start command | `npm start` or `node <file>` | Validated by `RE_CMD`; must honor `PORT` env for API |
| Health path | `/` (API) | Reuse existing health check; worker: "unit active for N seconds without restart" |
| Memory | 300M + `--max-old-space-size` derived | Both systemd `MemoryMax` and Node heap flag |
| Graceful stop timeout | 30s | Matters for worker draining |

### 2.3 Node SSR (Next / Nuxt)

| Field | Default | Notes |
|-------|---------|-------|
| Framework preset | Next / Nuxt / other | Preset fills build output + start command (Next `standalone`, Nuxt `.output/server/index.mjs`) |
| Node version | as above | |
| Build | CI always | Mandatory: SSR builds exhaust 2 GB; Forge also treats SSR as always zero-downtime |
| Start command | preset | `node .next/standalone/server.js` / `node .output/server/index.mjs` |
| Health path | `/` | Needs warm-up allowance (first request after start is slow) |
| Static assets | served by nginx from release (`_next/static`, `/_nuxt/`) | Optional optimisation, avoids Node serving hashed assets |
| Public build vars | from existing `app-buildenv` | `NEXT_PUBLIC_*` / `VITE_*` are baked at build time: editing runtime env does not change them |
| Memory | 400-600M | Next idle ~150-300 MB; needs highest default of the four |

### 2.4 Plain PHP / WordPress

| Field | Default | Notes |
|-------|---------|-------|
| Flavor | Plain PHP (git) / WordPress (installer) / Plain PHP (upload) | WordPress and upload flavors have **no releases/rollback** (Vito marks WP as no-deployments; plugins/uploads mutate in place) |
| PHP version | newest installed | |
| Web directory | `public` / `.` | Plain PHP; WordPress fixed at root |
| Database | create MySQL (default for WP) | Credentials written to `wp-config.php` by agent, never shown in logs |
| WordPress install | wp-cli `core install` with site title, admin user, admin email, generated admin password (shown once) | Avoids exposing the public web installer (Forge warns about exactly this window) |
| Writable dirs | `wp-content/uploads`, cache dirs | Owned by app user; PHP-FPM runs as same user (isolation) |
| Backup | include DB + `wp-content` | Reuse existing backup/restore with schedule |
| Hardening | disallow file edit, block `xmlrpc` optional | Cheap `wp-config` constants; keep optional |

### 2.5 Existing types (Static/SPA, Python)

Keep as-is; the wizard just exposes their current JSON fields (`static`, `spa`, `proxy`, `python.*`, `build.*`, `shared`, `keep`) as typed inputs. "Adopt existing unit/vhost" stays in the advanced path.

---

## 3. Feature Landscape

### Table Stakes (the milestone is incomplete without these)

| Feature | Why Expected | Complexity | Notes / Dependencies |
|---------|--------------|------------|----------------------|
| Type-aware create-app wizard (type, basics, source, runtime, DB, review) | Every reference panel has it; the JSON editor is the owner's #1 error source | MEDIUM | Needs per-type spec schema in `vpsctl` (`type` key + per-type `app_validate`). Wizard only builds the spec; JSON view stays as "Advanced". Frontend only for type presets; **validation stays in `vpsctl`** |
| Sensible per-type presets (memory, health path, start cmd, shared paths, PHP/Node version) | Forge/CloudPanel default everything | LOW | Presets live in the agent (single source of truth) and are returned by a `app-presets` read command so UI and CLI agree |
| Only installed runtimes selectable, with "install now" shortcut | Forge limits PHP version to installed; wizard dead-ends otherwise | LOW | Reuses existing install jobs (PHP-FPM versions, `/opt/node`, uv) |
| Inline validation + plain-language errors with a suggested fix | Forge ships classified error + solution pages | LOW-MED | Agent validation messages already localised; surface per field, not as one toast |
| Deployments history per app (what/when/duration/trigger/status, **including failed**) | Forge "Deployments" tab; owner asked for it | MEDIUM | **Today's history = release dirs on disk (successes only); job logs are pruned to 40 across all kinds.** Needs a durable per-app deploy record (id, sha, message, trigger manual/CI/rollback, start, duration, status, release id, log path) with its own retention (e.g. 30 records, log capped per record). Prerequisite for rollback-from-history and per-deploy log |
| Per-deploy log viewer (persisted, not only live) | Forge shows script output per deployment | LOW-MED | Depends on deploy record. Copy/rotate job log into the app's deploy dir at job end; secrets scrubbed |
| Live step progress during deploy | Owner-requested; Forge only shows raw output | MEDIUM | Existing jobs already log `▶ n.` lines and poll by byte offset. Add structured markers (e.g. `##step id state`) emitted from one helper, parsed client-side into a stepper (fetch, install, build/upload, migrate, start new, health check, switch, drain). Backward compatible with plain log |
| DNS check before issuing SSL | Most common Let's Encrypt failure; Forge/others added troubleshooting for it | MEDIUM | New read-only agent command `dns-check <domain...>`: resolve A/AAAA for domain **and every alias** (the cert request includes all names, so one bad alias fails the whole issuance), compare to the server's public IP(s), flag AAAA pointing elsewhere, CNAME chain, CDN/proxy IP ranges, port 80 reachable. Gate the SSL button; "continue anyway" allowed. Protects against Let's Encrypt failed-validation rate limits. Depends on: vhost already active on :80 (existing requirement of `job_app_ssl`) |
| Env var editing (view, add, change, delete) per app | Forge Environment tab; Ploi users requested it | MEDIUM | New agent commands (get/set) on the app's shared env file; atomic write, mode 0640 owned by app user, key regex, size cap, keep last N versions. Secrets masked by default, reveal on click, never in job logs or the local cache. Depends on: shared env path convention per type (`.env` for Laravel/PHP, `shared/*.env` for Node/Python; `python.env_file` already requires being in `shared`) |
| "Save" vs "Save and apply" for env | Forge offers config:cache / queue:restart after save | MEDIUM | Apply = safe re-activation of the *current* release through the existing blue/green + health check (not an in-place restart); for Laravel also `config:cache` + `queue:restart`. Depends on: env editing, activation code. Clarify in UI that build-time public vars (`NEXT_PUBLIC_*`, `VITE_*`) are not changed by this |
| Rollback from the history list | Forge keeps N releases for rollback | LOW | Already exists on the Release tab; just surface it on the deploy record. Show a Laravel warning: migrations are not reverted |
| Deploy failure keeps old release + alert | Core Value; Forge behaviour | LOW | Already done for Python/static; **each new type must meet the same bar** (acceptance criterion, not a feature) |
| Per-app resource limits by default | 2 GB VPS constraint | LOW | `MemoryMax`, PHP-FPM `ondemand`, Node `--max-old-space-size`; one preset table |
| Laravel: composer install, migrate, storage link, shared `.env`/`storage`, queue worker, scheduler | Forge/Cipi/Vito baseline for the type | HIGH (as a group) | New runtime kind: PHP-FPM pool per app + fastcgi vhost (not an HTTP upstream on 8100/8101). Queue worker = systemd unit with restart on deploy; scheduler = systemd timer. See dependency graph |
| Node API / worker apps | CloudPanel/Ploi baseline | MEDIUM | Closest to existing Python app (same blue/green, `${PORT}`); worker variant needs no vhost and a different health notion |
| Node SSR apps (Next/Nuxt) | Forge, CloudPanel | MEDIUM | Node API + CI build artifact upload (existing static-upload pattern, but uploads a runnable bundle) + warm-up-tolerant health check |
| Plain PHP / WordPress | RunCloud/CloudPanel/Forge baseline | MEDIUM-HIGH | Shares the PHP-FPM pool primitive with Laravel. WordPress = no release/rollback mode (in-place), wp-cli install, backups of `wp-content` + DB |
| Domain handling: aliases + www canonical redirect | Forge per-domain www redirect types | LOW | Aliases already limited to 5; add "redirect www to apex / apex to www / none" option to vhost render |
| Catch-all vhost for unknown hosts (return 444) | Forge provisions it by default | LOW | Verify existing nginx baseline; add if missing so a mis-pointed domain never shows another app |
| Delete app with impact summary + typed confirmation (keep data / backup option) | Basic lifecycle | LOW-MED | Confirm dialogs with impact already exist; check that delete covers new artifacts (pool, timer, worker unit, DB) |
| Multi-server: always-visible server label, per-server cache, agent version shown, mismatch banner | A wrong-server action is the highest-impact UI error with 2-3 machines | LOW-MED | Server switcher exists. Add: server chip on every page and in every confirm dialog; `vpsctl` version vs dashboard-expected version; unreachable server shows cached data (partly exists) |
| Telegram notification on deploy success/failure | Forge notifications | LOW | Telegram alerting exists; deploy failure alert exists for CI. Add success (optional) and manual-deploy outcomes |

### Differentiators (fit the Core Value; beyond what a solo admin strictly needs)

| Feature | Value Proposition | Complexity | Notes |
|---------|-------------------|------------|-------|
| End-to-end ACME probe from the dashboard machine | The dashboard runs locally, i.e. *outside* the VPS, so it can fetch a token over the public internet and prove port 80 + DNS actually reach this server, which no on-server check can | MEDIUM | Agent writes a one-time token under `ACME_ROOT`; dashboard curls `http://<domain>/.well-known/acme-challenge/<token>`; agent removes it. Most reliable pre-flight and avoids burning LE rate limits |
| Server memory budget view in the wizard | Shows "this app reserves X MB; Y MB uncommitted of 2 GB" before creating; warns on overcommit | LOW-MED | Sum of `MemoryMax` across app slices + MySQL + PHP-FPM pools vs RAM (+swap). Directly addresses the 2 GB constraint; competitors don't |
| Review step with "what will be created" + diff against existing spec | "Safe and boring": owner sees every root-level artifact before it exists | MEDIUM | Agent dry-run (`VPSCTL_DRYRUN` machinery exists) returns the artifact list; UI renders it |
| Structured step stepper with per-step duration and "which step failed" | Faster diagnosis than reading logs; Forge lacks it | MEDIUM | Same markers as live progress, stored on the deploy record |
| Framework hints after first fetch (detect Laravel/Next/Nuxt/queue/scheduler needs) | Forge reads `composer.lock` to show Laravel panels; avoids wrong-type apps | MEDIUM-HIGH | Needs repo contents: only after prepare has cloned it. Use for warnings ("package.json has no start script", "laravel/horizon found: queue worker preset") not for auto-config. Defer to v1.x |
| Laravel maintenance-mode toggle | Forge has it; cheap | LOW | `artisan down/up` as app user, allowlisted |
| Pre-activate / post-activate hook as one typed command (run as app user, not root) | Forge's deploy script covers migrations, cache clears, custom steps | MEDIUM | Single optional command validated by `RE_CMD`, executed as the app user inside the job. Not a free-form root script |
| "Re-apply current release" (safe restart through blue/green) as a first-class button | Env change, Node/PHP upgrade, memory change all need it; avoids raw `systemctl restart` on live sites | LOW | Exists internally; expose it. Pairs with env "Save and apply" |
| Settings change history (spec/env versions, last N) | Undo an env typo without a backup restore | LOW-MED | Small ring buffer beside the file; mask values in the diff view |
| Wizard resume / draft (leave and come back) | Wizard spans a deploy-key step and a DNS wait | LOW | Store draft spec in the dashboard data dir; nothing sent until "Create" |

### Anti-Features (commonly requested, problematic here)

| Feature | Why Requested | Why Problematic | Alternative |
|---------|---------------|-----------------|-------------|
| Free-form deploy script editor run as root | Forge/Ploi have it | Breaks the allowlisted-root-agent security model (one bug = root); hard to validate; zero-downtime macros are easy to break | Fixed per-type pipeline + 1-2 typed hook commands run as the app user |
| Inbound deploy webhook URL | Forge "deployment hook" | Exposes a control surface; the dashboard is local-only; no public endpoint exists | Existing GitHub Actions + restricted SSH key (`ci <app> deploy <sha>`) |
| Web terminal / "run any command" | Forge Commands, Ploi | Same as above; shell on server through a browser tab | SSH from the owner's terminal for one-offs; allowlisted buttons for known tasks (artisan maintenance, wp-cli known commands later) |
| Laravel Octane / Horizon / Reverb / Inertia SSR toggles | Forge Laravel panel | Octane conflicts with symlink/blue-green (Forge itself says not to combine); Horizon/Reverb need Redis + extra RAM; each is a separate runtime on 2 GB | Plain queue worker + scheduler now; revisit Horizon only when a real app needs it |
| Building frontends on the VPS | "One click deploy from git" | OOM on 2 GB, kills live sites | CI/local build, VPS only activates (existing decision); Next/Nuxt builds in CI |
| Supervisor / PM2 as process managers | Ploi/CloudPanel default | Extra daemons + memory; second source of truth next to systemd | systemd units + slices (existing model) |
| Docker / containers | Coolify, Easypanel | Out of scope; RAM overhead | systemd + per-app user |
| Fleet dashboard, app clone/sync between servers, provisioning from templates | Cipi sync, Forge fleet | Owner explicitly out of scope with 2-3 machines | Per-server view with a clear server chip |
| Branch preview / staging clones, wildcard preview domains | Cipi, Vercel-style | RAM and DNS complexity for a lab box | Create a second app by hand if needed |
| Team permissions, billing, cloud-provider integrations | Forge/RunCloud | Single admin | None |
| DNS-01 with provider API tokens (Cloudflare/Route53...) | Wildcard certs | Secrets for DNS accounts on the VPS; wildcard not needed for named domains | HTTP-01 with pre-flight DNS/ACME probe; revisit only if wildcard needed |
| "Auto-detect everything" wizard (zero questions) | Looks magical | Wrong guesses produce live-site misconfiguration; needs private repo clone before the app exists | Explicit type choice + hints after first fetch |
| In-place deploy mode (non-zero-downtime) as a choice | Forge "standard deployment" | Contradicts Core Value; Forge itself says Next/Nuxt must not use it | Releases for all git-deployed types; WordPress is the only in-place type and is not git-deployed |
| Editing raw nginx vhost text per app | Forge nginx editor | Bypasses `nginx -t` + rollback guarantees in activation | Typed vhost options (max_body, www redirect, extra proxy locations) |

---

## 4. Feature Dependencies

```
Per-type spec schema in vpsctl (type key, presets, per-type validate)
    ├──required-by──> Create-app wizard (UI only renders/collects, agent validates)
    ├──required-by──> Node API/worker  ──required-by──> Node SSR (adds CI-built bundle upload)
    └──required-by──> PHP-FPM pool primitive ──required-by──> Plain PHP ──> WordPress (in-place mode, wp-cli)
                                              └──required-by──> Laravel (composer, migrate, queue unit, scheduler timer)

Structured step markers (one helper in vpsctl)
    ├──required-by──> Live step progress (UI stepper)
    └──required-by──> Deploy record (per-step status/duration)
            └──required-by──> Deployments history list ──> Per-deploy log viewer ──> Rollback from history
                       (all new types must emit the same markers, so build markers FIRST)

Env editing (get/set on shared env file)
    └──required-by──> "Save and apply" (needs re-activate current release)
            └──needs──> existing blue/green activation + health check

DNS check (read-only agent cmd)
    ├──gates──> Issue SSL (existing job_app_ssl, needs vhost on :80 active)
    └──enhanced-by──> ACME probe from dashboard machine
    └──also-used-by──> Wizard domain step (early warning, non-blocking)

Server memory budget view ──enhances──> Wizard (needs per-app MemoryMax in specs; already present)
Agent version/mismatch banner ──required-by──> any new agent command the dashboard calls
                                   (dashboard must degrade gracefully on an older vpsctl: install-remote.sh redeploy is the fix)

Octane/Horizon ──conflicts──> blue/green symlink release model (anti-feature)
WordPress ──conflicts──> releases/rollback (in-place only)
```

### Dependency Notes

- **Wizard requires the agent-side type schema:** the wizard must not become a second validator. The existing rule (validation lives in `vpsctl`, PHP/JS only mirror it) means schema + presets land in the agent first, then the form.
- **Deploy history requires its own store:** release dirs only record successes, and `cmd_job_start` prunes job files to 40 across all job kinds. Per-app records must be written by the agent at job end, independent of the job tray.
- **Step markers before new types:** retrofitting markers into Laravel/Node/SSR pipelines after they are built means touching every pipeline twice. Emit them from one helper, adopt in existing Python/static deploys first, then every new type uses it by default.
- **PHP types do not use the 8100/8101 port pair as an upstream.** The "health check the candidate before switching" guarantee needs an equivalent for PHP-FPM (e.g. a loopback-only candidate server block serving the new release through the same pool, probed with a Host header, then the symlink/vhost switch). This is the highest-risk design item of the milestone; flag for deeper research in the ARCHITECTURE/phase planning step.
- **Env "apply" must not restart in place:** reuse the activation path so a bad env value fails the health check and the old instance keeps serving.
- **DNS check gates SSL, not app creation:** the vhost on :80 must exist before ACME HTTP-01 can work, so the order is create app -> activate -> DNS/ACME pre-flight -> issue SSL. In the wizard it is an early *advisory* warning only.
- **New agent commands need a version handshake:** the dashboard is local and may be newer than the VPS agent; redeploying vpsctl via `install-remote.sh` is the only no-confirmation VPS change, so surface "agent too old" instead of failing silently.

---

## 5. MVP Definition

### Launch With (this milestone, in recommended build order)

1. **Foundations (everything else depends on them)**
   - [ ] Per-type spec schema + presets in `vpsctl`; spec `type` key; agent version handshake
   - [ ] Structured step markers + persisted per-app deploy record and log (adopt in existing Python/static deploys)
2. **Visible wins on existing apps**
   - [ ] Deployments history + per-deploy log + live step progress (Python/static first, so the UX is verified on the real `mailchecker` app)
   - [ ] DNS check (A/AAAA/aliases/port 80) gating SSL issuance
   - [ ] Env var editing with masked values + save-and-apply via safe re-activation
3. **Wizard shell** replacing JSON as default (existing types: static, Python), JSON kept as Advanced, review step, draft save
4. **New runtimes, cheapest first** (validate each with a tiny sample app, none exists yet)
   - [ ] Node API / worker (reuses blue/green)
   - [ ] Node SSR (adds CI bundle upload, warm-up health)
   - [ ] PHP-FPM pool primitive -> Laravel (migrate, queue unit, scheduler timer)
   - [ ] Plain PHP -> WordPress (in-place mode, wp-cli install, backup coverage)
5. **Multi-server hardening + UX pass** interleaved: server chip everywhere, agent-version banner, items from real use (owner's "còn chỗ khó dùng" list is still unspecified; collect concrete cases while using the wizard on the sample apps)

### Add After Validation (v1.x)

- [ ] ACME probe from the dashboard machine - once basic DNS check proves insufficient
- [ ] Memory budget view - once more than 3-4 apps share a server
- [ ] Framework hints after first fetch - once real apps expose wrong-preset mistakes
- [ ] Typed pre/post-activate hook command - once an app needs a step the presets lack
- [ ] Laravel maintenance-mode toggle; settings change history
- [ ] Deploy success notifications (failure alerts already exist)

### Future Consideration (v2+)

- [ ] Horizon / Reverb / Octane - only when a real app requires them and RAM allows
- [ ] DNS-01 / wildcard certificates - only with a concrete wildcard need
- [ ] Provisioning a blank VPS from the panel - explicitly out of scope today

---

## 6. Feature Prioritization Matrix

| Feature | User Value | Implementation Cost | Priority |
|---------|------------|---------------------|----------|
| Per-type schema + presets in agent | HIGH | MEDIUM | P1 |
| Structured step markers + deploy record + log persistence | HIGH | MEDIUM | P1 |
| Deployments history + per-deploy log | HIGH | MEDIUM | P1 |
| Live step progress | HIGH | MEDIUM | P1 |
| Create-app wizard (JSON as advanced) | HIGH | MEDIUM | P1 |
| DNS check before SSL | HIGH | MEDIUM | P1 |
| Env var editing + save-and-apply | HIGH | MEDIUM | P1 |
| Node API / worker | HIGH | MEDIUM | P1 |
| Node SSR | MEDIUM-HIGH | MEDIUM | P1 |
| Laravel (pool, composer, migrate, queue, scheduler) | HIGH | HIGH | P1 |
| Plain PHP / WordPress | MEDIUM | MEDIUM-HIGH | P2 (after Laravel; shares the pool) |
| Multi-server chip + agent version banner | HIGH | LOW | P1 |
| www redirect option + catch-all vhost check | MEDIUM | LOW | P2 |
| Delete app covering new artifacts | MEDIUM | LOW-MED | P1 (must ship with each type) |
| Review step / dry-run artifact list | MEDIUM | MEDIUM | P2 |
| ACME probe from dashboard | MEDIUM | MEDIUM | P2 |
| Memory budget view | MEDIUM | LOW-MED | P2 |
| Framework hints after fetch | LOW-MED | MEDIUM-HIGH | P3 |
| Typed hook command | MEDIUM | MEDIUM | P3 |
| Maintenance mode / env history / wizard drafts | LOW-MED | LOW | P3 |

**Priority key:** P1 = must ship this milestone; P2 = should ship, cut first if time-boxed; P3 = later.

---

## 7. Competitor Feature Analysis

| Feature | Forge | RunCloud / CloudPanel / Vito | Cipi | Our approach |
|---------|-------|------------------------------|------|--------------|
| Create form | Type + repo + advanced modal (web dir, PHP, isolation, push-to-deploy, zero-downtime) | RunCloud: 9 fields incl. system user, SSL, DB, backup. CloudPanel: 1-3 fields per type | CLI flags per type | Type cards, 2-5 fields per type, Advanced disclosure, review step; agent owns validation |
| Node apps | Next/Nuxt type, always zero-downtime | CloudPanel: domain + Node version + port; Vito: build/start scripts | Node type, zero-downtime | Blue/green on port pair (already built), CI builds, systemd |
| Deploy history | Paginated list: commit, time, duration, full output; failures included | Vito has deployments for PHP/Laravel only | Not documented | Per-app durable record incl. failures + per-step status |
| Live progress | Raw script output after/while running | n/a | n/a | Stepper over structured markers (differentiator) |
| Zero-downtime | Symlink releases, last 4 kept | n/a | Symlink + health check + auto-rollback; blue/green for Rust/Go | Blue/green + health check already; extend per type |
| Env editing | `.env` editor, optional config:cache / queue:restart, encrypted env | Vito: `.env` for PHP/Laravel | Prepared pre-deploy, no editor documented | Masked editor + save-and-apply through safe re-activation |
| SSL pre-checks | Classified LE errors with solutions; DNS-01 via CNAME | Basic/advanced Let's Encrypt | `cipi ssl install` | Pre-flight DNS + alias check, optional ACME probe from local dashboard |
| Queue/scheduler | Supervisor workers, scheduler toggle, Horizon/Octane/Reverb | Vito: queues | Laravel-first | systemd unit + timer; no Horizon/Octane |
| Multi-server | Account-level fleet | per account | `cipi sync`, fleet GUI | Per-server view only, strong server labeling |

---

## 8. Open questions for requirements/phase research

1. **PHP candidate-release health check design** (how to verify a PHP release before switching, given no upstream port): needs ARCHITECTURE-level research and a prototype on a sample Laravel app. Also `$realpath_root` / opcache behaviour on symlink swap.
2. **WordPress in-place mode:** how backups, updates (core/plugin auto-update) and "no rollback" are presented without contradicting the "deploy is safe" promise.
3. **Owner's "còn chỗ khó dùng" UX items:** unspecified; treat the UX pass as a collection task using the wizard + sample apps, not a pre-defined list.
4. **Queue worker graceful stop** on a 1 vCPU box: restart timing vs in-flight jobs (`TimeoutStopSec`, `queue:restart` needs a persistent cache driver; Forge documents the silent-failure case with the `array` driver).
5. **Env file format** per runtime (phpdotenv vs systemd `EnvironmentFile` vs `node --env-file`): quoting/`$` expansion differences make a single editor tricky; decide per type in STACK/ARCHITECTURE.
6. **FlashPanel specifics:** not found; if the owner remembers specific FlashPanel behaviours they liked, capture them directly since the comparison here rests on Forge/RunCloud/CloudPanel.

---

## Sources

- Laravel Forge docs, sites / creating sites (HIGH-quality vendor docs, read directly): https://laravel.com/forge/docs/sites/the-basics
- Forge deployments (history, zero-downtime, push to deploy, shared paths, notifications, health checks): https://laravel.com/forge/docs/sites/deployments
- Forge Laravel panel (scheduler, maintenance, Horizon, Octane, Reverb, Inertia SSR): https://laravel.com/forge/docs/sites/laravel.md
- Forge environment variables: https://laravel.com/forge/docs/sites/environment-variables.md
- Forge queues: https://laravel.com/forge/docs/sites/queues.md
- Forge domains and SSL (HTTP-01 vs DNS-01, www redirects, catch-all): https://laravel.com/forge/docs/sites/domains.md
- Forge Let's Encrypt troubleshooting post (title only seen in search; body not read): https://laravel.com/blog/forge-better-letsencrypt-troubleshooting-with-solutions
- RunCloud, create a web application: https://runcloud.io/docs/create-a-web-application
- CloudPanel, add site (fields per type): https://cloudpanel.io/docs/v2/frontend-area/add-site
- Vito Deploy site types: https://vitodeploy.com/docs/2.x/sites/site-types
- Cipi README: https://raw.githubusercontent.com/cipi-sh/cipi/master/README.md
- Ploi Node.js page (marketing, LOW): https://ploi.io/nodejs
- Ploi public roadmap (requests, LOW): https://roadmap.ploi.io/projects/2-site-level-requests
- Project code reviewed for current-state claims: `vps/agent/vpsctl` (`app_validate`, `job_app_ssl`, `cmd_job_start` job pruning, `app_releases`), `vps/dashboard/index.php` action list, `.planning/PROJECT.md`, `.planning/codebase/ARCHITECTURE.md`

---
*Feature research for: self-hosted server/deploy panel (VPS Portal, subsequent milestone)*
*Researched: 2026-12-12*
