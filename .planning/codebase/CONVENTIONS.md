---
last_mapped_commit: c72fa98d54d37546919c284a5e28f013f5dcb399
last_mapped_at: 2026-12-12
---
# Coding Conventions

**Analysis Date:** 2026-12-11

Repo layout: two independent apps, `wsl/` (Dev Portal, runs on WSL) and `vps/` (VPS Portal, dashboard runs locally and controls a VPS over SSH). Both share the same style, and `vps/dashboard/assets/js/core.js` is a documented copy of `wsl/assets/js/core.js` ("giữ đồng bộ khi sửa" / keep in sync). Code comments, docblocks, error messages and UI strings are Vietnamese. Keep new comments and user-facing strings in Vietnamese; keep identifiers in English-like camelCase/snake_case as described below.

## Languages and Tooling

- PHP 8+ (`declare(strict_types=1);` in every `.php` file, including tests). No Composer, no PHPUnit, no PHP_CodeSniffer config.
- JavaScript: native ES modules (`export`/`import`), no bundler, no `package.json`, no ESLint/Prettier config. Served as-is from `assets/js/`.
- Python 3 standard library only: `vps/agent/vpsctl` (shebang `#!/usr/bin/python3 -I`, targets Python 3.10).
- Bash: `wsl/devctl`, `wsl/install.sh`, `vps/install.sh`, `vps/agent/bootstrap.sh`, `vps/agent/install-remote.sh`, `vps/dashboard/bin/build-local.sh`, `wsl/tests/smoke.sh`.
- Perl: `wsl/nginx-validate.pl`.
- No formatter or linter is configured. Consistency comes from copying the existing style. Syntax checks are done by the tests (`php -l`, `node --check`, `bash -n`, `py_compile`; see TESTING.md).
- No `.editorconfig` in the repo.

## Naming Patterns

**PHP files:**
- Lowercase single word file names in `lib/`: `bootstrap.php`, `transport.php`, `ci.php`, `build.php`, `probes.php`, `actions.php`. Entry points are `index.php` (web + JSON API), `collector.php` / `du.php` (CLI/cron helpers at `wsl/`).
- Rule: every file under `lib/` must refuse direct HTTP access. Each one starts with `if (!defined('DEVPORTAL')) { http_response_code(404); exit; }` (WSL) or `if (!defined('VPSPORTAL')) { http_response_code(404); exit; }` (VPS). Use the same guard in any new lib file. Example: `vps/dashboard/lib/ci.php` uses the short form `defined('VPSPORTAL') || exit;`.

**PHP functions:**
- camelCase with a domain prefix shared by all functions of one module: `ciRepoSlug`, `ciKnownHosts`, `ciWorkflow`, `ciEnable` (`vps/dashboard/lib/ci.php`); `sshOpts`, `sshKey`, `sshEnsureKey`, `remoteCommand`, `runArgv`, `runDetached`, `mono` (`vps/dashboard/lib/transport.php`); `alertsRun`, `alertsOpen`, `alertAck` (`wsl/lib/alerts.php`); `hostsParse`, `hostsPsScript`, `hostsElevate` (`wsl/lib/hosts.php`).
- Helpers that build shell or PowerShell text end with `Script` or `Cmd`: `hostsCmdScript`, `certAddScript`, `dbRestoreScript`, `duCleanCmd`.
- Predicates use an `is` prefix (`isProject`) or a `*Ready`/`*Covers` suffix style (`ctlReady`, `certCovers`); check the existing module before adding a new one.
- Handlers for HTTP actions: `handleAct()` in `wsl/lib/actions.php`; `needServer()` in `vps/dashboard/index.php`.

**PHP constants:**
- UPPER_SNAKE_CASE via `const` (not `define`). Regex patterns are named `RE_*` and hold single-quoted pattern strings:
  - `RE_SRV_ID`, `RE_JOB_ID`, `RE_ARG`, `RE_SSH_USER`, `RE_HOSTNAME` in `vps/dashboard/lib/bootstrap.php`
  - `RE_SITE_NEW`, `RE_SITE_ANY`, `RE_VER`, `RE_DB` in `wsl/lib/bootstrap.php`
  - Allowlists are `*_ACTIONS` / `CI_SECRETS` style arrays (`SVC_ACTIONS`, `CI_SECRETS`, `PHP_VERSIONS`).
- Timeouts: `SSH_CONNECT_TIMEOUT`, `SSH_PERSIST`.

**PHP variables:** short local names are normal in the codebase: `$s` (server), `$r` (result), `$e` (error), `$rc`, `$st`, `$tmp`, `$dir`. Descriptive names are used for longer-lived values (`$hostHeader`, `$forced`). Superglobal-like config is read through `global $HOME;` inside functions.

**Python (`vps/agent/vpsctl`):**
- `snake_case` for functions (`os_info`, `cpu_usage`, `unit_names`, `cmd_status`), UPPER_CASE for module constants (`STATE_DIR`, `WATCH_UNITS`, `VERSION`), `RE_*` compiled regexes (`RE_UNIT = re.compile(...)`).
- Command handlers are named `cmd_<name>` and dispatched through the `COMMANDS` table. Private helpers start with `_` (`_server_blocks`).
- Exception class: `class Fail(Exception)` for user-facing errors.

**JavaScript:**
- camelCase for functions and variables (`fmtBytes`, `fmtDur`, `toastResult`, `claimButton`, `fixPathInput`). Short helper aliases are exported as `$` and `$$` (DOM query shortcuts).
- Module files are named by feature: `disk.js`, `procs.js`, `projects.js`, `alerts.js`, `apps.js`, `backup.js`, `monitor.js`, `manage.js`. `app.js` is the entry module.
- Constants (`TOKEN`) are `UPPER_CASE` in `core.js`.

**Shell:**
- Scripts use `set -euo pipefail` (`vps/agent/bootstrap.sh`, `vps/install.sh`, `vps/dashboard/bin/build-local.sh`) or `set -uo pipefail` when errors must be handled manually (`wsl/devctl`, `wsl/tests/smoke.sh`).
- Functions and variables use lowercase with underscores (`check`, `ok`, `bad`, `json`, `pass`, `fail`).

**Identifiers in data:**
- Server id: lowercase slug, regex `RE_SRV_ID` (`^[a-z0-9][a-z0-9-]{0,30}$`). Derived from the display name (`Lab 2GB` becomes `lab-2gb`).
- Job ids: `YYYYMMDD-HHMMSS-xxxx` (VPS, `RE_JOB_ID`); local jobs `l-<12 hex>`; WSL root jobs `r-<12 hex>`, user jobs `u-<12 hex>`.
- Systemd units and users per app: `app-<name>` (user and `app-<name>.slice`).
- Files: IDs go into file names directly after validation (`<jobId>.log`, `<jobId>.json`, `<jobId>.exit`).

## Code Style

**PHP formatting:**
- 4-space indent, no tabs (0 tab-indented lines in `wsl/` and `vps/`).
- Function and method bodies open with the brace on its own line (Allman style):
```php
function out(array $d, int $code = 200): never
{
    if (PHP_SAPI === 'cli' && defined('VPSPORTAL_TEST')) {
        throw new OutException($d);
    }
    ...
}
```
- Control structures put `{` on the same line (`if (...) {`, `foreach (...) {`).
- One-line guards and short closures are used freely: `if (!is_dir($d)) { @mkdir($d, 0700, true); }`, `static fn ($f) => ...`.
- Arrays of allowlists and tables are written on one line or as a multi-line `const` array with aligned `=>` (see `SETTINGS_SCHEMA` in `wsl/lib/bootstrap.php`).
- `declare(strict_types=1);` is the first statement after `<?php`, followed by a Vietnamese header comment (`/* VPS Portal: ... */`).
- Use `int`/`string`/`array` type declarations and return types on every function (`: string`, `: array`, `: never`, `: ?string`, `: void`). Use `?T` for nullable values. Use `static fn`/`static function` for closures that do not need `$this` or outer scope.

**Section dividers:**
- PHP: `/* ---------- Tên mục ---------- */` (`wsl/lib/bootstrap.php`, `wsl/lib/actions.php`), or `/* ----- Site ----- */` for action groups in `handleAct()`.
- JS: `/* ---------- Toast: ... ---------- */`.
- Keep this divider style for new sections.

**JavaScript formatting:**
- 2-space indent, semicolons, single quotes for strings and object keys in `core.js` and most modules. Template literals for interpolation (`` `${d} ngày ${h} giờ` ``).
- `const` by default, `let` where reassignment is needed. `var` is not used.
- Arrow functions are the majority style for callbacks and helpers (about 450 arrows vs about 180 `function` keyword uses). Named exported functions use `export function name(...)` when they are part of the module API.
- Use `async`/`await` with `try/catch/finally` for API calls (see `post()` below).
- DOM is built with template strings. Any user-controlled value inserted with `innerHTML` must go through `esc()` first. About 130 `innerHTML` uses exist, all relying on this rule.

**Python formatting (`vpsctl`):**
- 4-space indent, double-quoted strings. Messages use `%` formatting (`"%s lỗi %d" % (...)`); no f-strings appear in the file.
- Type hints are not used. Docstrings in Vietnamese describe behavior (module docstring explains the rules: allowlists, no shell, JSON-only output).

**Shell formatting:**
- Two-space indent in `wsl/devctl` and `vps/dashboard/tests/fake-ssh`; `set -euo pipefail` (or `set -uo pipefail`) at the top after the header comment.
- Each argument that goes to a remote shell is single-quoted per argument with the `escapeshellarg()` rule (`remoteCommand()` in `vps/dashboard/lib/transport.php`).

## Import Organization

**PHP:**
- Entry files load libraries with `require __DIR__ . '/lib/bootstrap.php';` (absolute from `__DIR__`), then the other lib files in the order they are needed. `bootstrap.php` comes first and is never skipped.
  - VPS: `vps/dashboard/index.php` requires `lib/bootstrap.php`, `lib/transport.php`, `lib/build.php`, `lib/ci.php` in that order.
- Tests `require` the same lib files they exercise (`vps/dashboard/tests/unit.php`).
- No autoloader and no namespaces. Everything is global.

**JavaScript:**
- Relative ES module imports (`import { $, esc, toast } from './core.js';`). Load the entry module with `<script type="module">` from `index.php`.
- Vendor code stays under `assets/vendor/` (uPlot). Do not edit vendor files.

**Python:**
- Standard library imports only, one per line, sorted alphabetically (`fnmatch`, `glob`, `json`, `os`, `re`, `shutil`, `socket`, `subprocess`, `sys`, `time`). Do not add third-party packages (the target host is Ubuntu 22.04 with its system Python).

**Path aliases:** Not used.

## Error Handling

**Return-shape convention (PHP):** functions return arrays with `ok` boolean and `error` or `out` text. Examples:
- `devctl()` in `wsl/lib/bootstrap.php`: `['ok' => bool, 'code' => int, 'out' => string]`
- `runArgv()` / `runDetached()` in `vps/dashboard/lib/transport.php`: positional `[exitCode, stdout, stderr]`
- `vpsctl()` results: `['ok' => false, 'error' => '...']` or `['ok' => true, ...payload]`

**HTTP/API handlers:** use `out(array $d, int $code = 200): never` for success and `fail(string $msg, int $code = 200): never` for errors. Both terminate the request. Error responses still return HTTP 200 with `ok: false` unless a code is given, so the front end can show the message. Use `fail()` for validation failures:
```php
case 'service':
    if (!preg_match('/^(nginx|mysql|redis-server|php[78]\.[0-9]-fpm)$/', $unit)) {
        fail('dịch vụ không hợp lệ');
    }
```
Error messages are Vietnamese, short, and say what to do next when possible (`'key bị từ chối → gợi ý chạy install-remote.sh'`, `'Chưa cài devctl/sudoers. Chạy: sudo bash install.sh'`).

**Validation pattern:** validate at the boundary, then trust the value.
- Regex allowlists (`RE_*`) and `in_array($x, [...], true)` checks come before any use of the value in a path, shell command or SQL-like string.
- Reject `\0` bytes and non-strings before building commands (`remoteCommand()` throws `InvalidArgumentException('tham số không hợp lệ')`).
- Build command arrays with `proc_open($argv, ...)` (no shell) when possible. Where a shell is needed (`ssh` remote command), quote every argument with `escapeshellarg()`.

**Exceptions:** used for programming and argument errors that must not reach the user as JSON (`InvalidArgumentException`), and for test-only control flow (`OutException` carries the `out()` payload when `VPSPORTAL_TEST` is defined). Other failures return arrays.

**Silencing:** `@` is used widely (about 86 occurrences) for best-effort filesystem calls where failure is acceptable (`@mkdir`, `@unlink`, `@chmod`, `@file_get_contents` for optional files). Do not use `@` on calls whose failure must be reported; check the result instead.

**Python (`vpsctl`):**
- Commands raise `Fail("message in Vietnamese")` for user-visible errors. `main()` catches `Fail` and returns `{"ok": false, "error": ...}`; the `__main__` block writes it as one JSON line and exits 1 on failure.
- `run(argv, check=True)` converts non-zero exit codes into `Fail`. Without `check`, `run` returns `(returncode, stdout)` and maps `FileNotFoundError` to `127`, `TimeoutExpired` to `124`.
- Output is always exactly one JSON object on stdout. Never print logs to stdout from `vpsctl`.

**JavaScript:**
- API calls return the JSON body and never throw to the caller. `post()` in `vps/dashboard/assets/js/core.js` (same in `wsl/assets/js/core.js`) converts network errors into `{ ok: false, error: 'Lỗi kết nối: ...' }`.
- `get()` throws on non-2xx (`throw new Error('HTTP ' + r.status)`); callers wrap it in `try/catch`.
- User feedback goes through `toast(msg, type)` or `toastResult(r, okMsg)`. Do not use `alert()`.

**Shell:**
- Scripts fail fast (`set -e`) except `wsl/devctl`, which uses `set -uo pipefail` and checks each step explicitly.
- Print progress with `▶ step` and success with `✔ ...`; use `[exit:N]` as the final marker in job logs (`vps/dashboard/bin/build-local.sh` and `vps/dashboard/lib/build.php`).

## Logging

**Framework:** none. There is no `error_log()` call in `wsl/` or `vps/`.

**Patterns:**
- Background work writes to job log files under the data dir (`dataDir('jobs') . "/$id.log"`), and the UI polls with an offset (`ljobStatus($id, $offset)`, `job-status <id> <offset>`).
- Monitoring state is stored in SQLite (WSL alerts, `wsl/lib/alerts.php`) or JSON files with mode 0600 (VPS alert config `alert.json`, `servers.json`).
- Never log tokens, Telegram bot tokens, private keys or full `.env` content. The VPS `alert-config` command masks the token when reading it back (`'token bị che khi đọc'` in the VPS tests).

## Comments

**When to comment:**
- File header comment after `declare` describing purpose and non-obvious rules in Vietnamese. Example: `/* VPS Portal: gọi vpsctl trên VPS qua SSH. ... */` in `vps/dashboard/lib/transport.php`.
- Explain the *why* of security or timing choices: `// restart/stop php-fpm hoặc nginx sẽ cắt đứt chính request này, nên chạy nền` (`wsl/lib/actions.php`), `// đồng hồ hệ thống có thể bị chỉnh nhảy ...` (`mono()`).
- Mark test-only hooks: `// test thay ssh bằng script giả (chỉ đọc biến môi trường ở CLI, php-fpm không có)`.

**Block comment style:** `/* ... */` multi-line blocks for headers and sections; `//` for single-line notes inside functions; `/** ... */` docblocks with `@return` for functions with a complex return shape (`@return array{ok:bool, range?:string, ...}` in `wsl/lib/store.php`).

**JSDoc/TSDoc:** not used in JavaScript. Use a single `/* ---------- ... ---------- */` section marker or a short `//` comment instead.

## Function Design

**Size:** functions are often long for action switches (`handleAct()` in `wsl/lib/actions.php`, `cmd_*` handlers in `vpsctl`). Keep new handlers short by moving logic into a named lib function and calling it from the `case` branch.

**Parameters:**
- PHP: typed parameters with defaults for optional timeouts (`int $timeout = 60`, `?string $stdin = null`). Pass arrays for multi-part specs (`array $srv`, `array $spec`).
- Python: positional `args` lists for commands (`cmd_status(args)`), `timeout` as a keyword.
- JS: options via object literal or a trailing default (`export function toast(msg, type = 'ok', ms)`).

**Return values:** explicit shape documented in the docblock or in the test expectations. Return arrays with `ok` for operations that can fail; return `null` for "not found" (`server(...)` returns `null`, `cacheGet` returns `null`).

## Module Design

**Exports:** PHP has no exports; each lib file defines global functions and constants, and the entry file decides what to load. JS modules export named functions and constants (`export const $`, `export function toast`).

**Barrel files:** not used.

**Data formats on disk:**
- JSON with `JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE` for API output (`out()` in `vps/dashboard/lib/bootstrap.php`).
- Sensitive files written with `chmod 0600` right after creation (`servers.json`, `alert.json`, `authorized_keys`).
- Directories with `0700` (data dir) or `0755` (shared release dirs).

## Security-Sensitive Conventions

These rules apply to every change in `vps/` and to the shell-out code in `wsl/`:

- Never build a shell string from user input. Use argv arrays with `proc_open` or `escapeshellarg()` per argument.
- Allowlist before use: service names, actions, PHP versions, domains, app names, file names inside backups (`backup-get` rejects names outside the expected pattern and files of other apps).
- The remote side only accepts the fixed `sudo -n /usr/local/bin/vpsctl <command>` form. New VPS commands must be added to the `COMMANDS` table in `vps/agent/vpsctl` (line ~3711) and validated there as well as in `vps/dashboard/lib/bootstrap.php` (`RE_ARG` is a first filter; vpsctl is the authority).
- Every write command in the dashboard requires the CSRF token (`X-Portal-Token` header) and must be a POST. Read commands are `GET ?part=...`. Keep the same split for new endpoints.
- The dashboard only accepts requests from `127.0.0.1`/`::1` with an allowed Host header (`vps/dashboard/index.php`). Do not relax this.
- Keep secrets out of the repo and out of test output. Test fixtures use placeholder values (`str_repeat('A', 35)` for fake tokens, `'dashboardKey...'` for fake keys).

## Adding New Code: Checklist

1. Put the new PHP function in the lib file that owns the domain (`ci.php` for CI, `transport.php` for SSH, `build.php` for local builds). Prefix it with the module name.
2. Add `declare(strict_types=1);` and the `defined(...) || exit` guard if it is a new file.
3. Validate every new parameter with a `RE_*` constant or an allowlist, and return `['ok' => false, 'error' => '...']` in Vietnamese on failure.
4. For a new VPS command, add it to `vpsctl`'s `COMMANDS` table, the matching `job-start` allowlist if it is long-running, and a test in `vps/dashboard/tests/unit.php` (see TESTING.md).
5. For a new JS module, export functions, use `esc()` for any HTML, call `post()`/`get()` from `core.js`, and show results with `toastResult()`.
6. Keep Vietnamese comments and strings consistent with the surrounding file. Do not mix English UI text into the Vietnamese UI.

---

*Convention analysis: 2026-12-11*
