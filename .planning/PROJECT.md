# DevPortal: VPS Portal

## What This Is

VPS Portal is a self-hosted control panel that replaced FlashPanel on a small (2GB) lab VPS. It is a PHP dashboard that runs locally (https://vps.localhost) and manages 2–3 VPS over SSH through a single allowlisted root agent (`vpsctl`). It is built for one person (the owner) to deploy and operate their own apps without a commercial panel. The repo also contains WSL Dev Portal, a local development dashboard that shares its origins with VPS Portal.

## Core Value

Deploying and running an app on the VPS must be safe and boring: a deploy never takes a live site down (blue/green + health check, old version kept on failure), and the owner can see at a glance whether everything is fine.

## Requirements

### Validated

- ✓ Dashboard ↔ VPS via SSH user `panel` that can only run `sudo -n /usr/local/bin/vpsctl` (allowlisted JSON commands, systemd-run jobs) — phases 0/1
- ✓ Server status: services, ports, security posture (effective sshd config via `sshd -T`), versions, KPIs — phases 0/1, vpsctl 0.8.2
- ✓ Software install jobs: PHP-FPM versions + extensions, MySQL tuning for 2GB, PostgreSQL, Redis, Node (/opt/node), uv/Python, fail2ban, swap — phase A/B
- ✓ Read-only inventory + audit (nginx sites, units, supervisor, MySQL, cron, certs, users, SSH keys, ufw, suspicious processes) — phase A/B
- ✓ App model `/srv/apps/<app>/{repo.git,releases,shared,current}`; static + Python apps; adopt an existing unit/vhost; blue/green activation on ports 8100/8101 with health check; release history + rollback — phase 2
- ✓ Monitoring: per-minute collector, uPlot history charts, per-app health/requests/5xx/latency, Telegram alerts with thresholds and reminders — phase 3
- ✓ Per-app databases (MySQL/PostgreSQL), daily backup at 03:30 Asia/Ho_Chi_Minh, SHA256-checked pull to local machine, restore with pre-restore snapshot — phase 4
- ✓ Push-to-deploy with GitHub Actions: per-app restricted SSH key, `buildenv` + `deploy <sha>`, failure keeps old release and alerts — phase 5
- ✓ UI redesign (3 rounds): task-based sidebar, "Cần chú ý" overview, per-app page with tabs (Tổng quan/Release/Backup/Push-to-deploy/Log/Cài đặt), in-app confirm dialogs with impact, persistent job tray, consistent status vocabulary (icon + label), 44px touch targets, light/dark — UI redesign (uncommitted at init time)
- ✓ FlashPanel removed from the lab VPS — confirmed by owner

### Active

- [ ] Finish post-FlashPanel cleanup: old `mail-checker-api` unit, old mailchecker source dir, leftover `baktest` backups; mark migration done
- [ ] Laravel apps: PHP-FPM pool per app, composer install, `artisan migrate` on deploy, queue worker, scheduler, storage link, shared `.env`
- [ ] Node API / worker apps: long-running Node process behind nginx (or worker without HTTP), per-app Node version, blue/green like Python
- [ ] Node SSR apps (Next/Nuxt): build (local or CI) + run Node server, blue/green + health check
- [ ] Plain PHP / WordPress sites: PHP-FPM pool, writable dirs, database, wp-cli friendly
- [ ] Create-app form/wizard per app type instead of hand-written JSON (JSON stays as an "advanced" option)
- [ ] UX pass on remaining hard-to-use spots (to be identified from real use; owner flagged "còn chỗ khó dùng" without specifics yet)
- [ ] Redo the UI to follow `docs/VPS Portal — Đặc tả UI UX.md` (visual system + layout mandatory; new features from it added as requirements) — Phase 01.1
- [ ] Multi-server stays solid for 2–3 machines: the server switcher plus the read-only Tổng quan / Cảnh báo / Job pages of Phase 01.1

### Out of Scope

- Fleet features beyond the read-only pages: provisioning blank VPS from templates and moving apps between servers — owner runs only 2–3 machines. The read-only cross-server pages (Tổng quan, Cảnh báo, Job) are in scope since Phase 01.1
- Cloud provider integrations, teams, billing, mail server, DNS server, Docker, file manager — FlashPanel features not needed for a personal lab
- Hosting the dashboard publicly — it runs on the owner's machine and reaches VPS over SSH; no web-exposed control surface
- Apache / OpenLiteSpeed — nginx only

## Context

- Brownfield repo, mapped in `.planning/codebase/` (STACK, INTEGRATIONS, ARCHITECTURE, STRUCTURE, CONVENTIONS, TESTING, CONCERNS).
- Stack: dashboard = PHP (no framework) `vps/dashboard/index.php` with `?part=` GET / `?act=` POST endpoints + vanilla ES modules (`assets/js/*.js`), uPlot vendored, single `assets/app.css` design system. Agent = `vps/agent/vpsctl`, Python 3.10 stdlib only, deployed with `vps/agent/install-remote.sh <ssh-host>`.
- Tests: `php vps/dashboard/tests/unit.php` (114 checks, runs vpsctl in DRYRUN with env overrides `VPSCTL_STATE`, `VPSCTL_APPS_ROOT`, `VPSCTL_BACKUP_ROOT`, `VPSCTL_CI_AK`), Playwright screenshots for UI checks.
- Live VPS: Ubuntu 22.04, 2GB RAM, 1 vCPU, swap 1.5GB; nginx, MySQL 8, PHP-FPM available, Python app `mailchecker` (static + Python, push-to-deploy on) at mailchecker.dqlab.org.
- No concrete Laravel/Node/WordPress app exists yet; app-type support should be validated with small sample apps.
- UI language is Vietnamese; design follows the design-taste-frontend skill (tokens, one accent, sentence case, icon+label status).

## Constraints

- **Resources**: 2GB RAM VPS — every new runtime must have memory limits (systemd MemoryMax, PHP-FPM ondemand, Node `--max-old-space-size`), idle cost near zero
- **Availability**: Live sites must not be interrupted — reload not restart; blue/green with health check; failures keep the running version
- **Security**: Dashboard never gets root shell; all privileged actions go through allowlisted `vpsctl` commands with validated args; CI keys restricted to one app's deploy; private keys never printed or stored in docs
- **Tech stack**: vpsctl stays Python stdlib-only (no pip on the VPS); dashboard stays framework-free PHP + vanilla JS
- **Operations**: Changes to the VPS other than redeploying vpsctl need the owner's confirmation; user `bibabibo` belongs to the owner and is not touched

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Local dashboard + SSH + allowlisted root agent instead of a web panel on the VPS | No exposed control surface, no extra RAM on the VPS | ✓ Good |
| Blue/green on two ports per app with health check | Zero-downtime deploys on a tiny box without containers | ✓ Good |
| GitHub Actions builds, VPS only activates | Frontend builds would exhaust 2GB RAM | ✓ Good |
| Read-only cross-server Tổng quan / Cảnh báo / Job pages (Phase 01.1) | Spec draws them; 2–3 servers fit a bounded loader (3 parallel, status first) | — Pending |
| Backups as tar + SHA256, pulled to local machine | Off-site copy without third-party storage | ✓ Good |
| Task-based sidebar + per-app pages (UI redesign) | Owner found features hard to find and app actions scattered | — Pending (just shipped) |
| Create-app wizard replaces JSON as the default path | JSON spec is the most error-prone step | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-13 after Phase 01.1 planning scope change*
