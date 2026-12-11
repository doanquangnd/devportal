---
last_mapped_commit: c72fa98d54d37546919c284a5e28f013f5dcb399
last_mapped_at: 2026-12-12
---
# Testing Patterns

**Analysis Date:** 2026-12-11

## Test Framework

**Runner:**
- No test framework is installed. There is no PHPUnit, Pest, Composer, `package.json` or CI config in the repo.
- Each test file is a standalone PHP CLI script that prints results and exits non-zero on failure (`exit($fail ? 1 : 0);`).
- Config: none. Tests load the production libs directly through `require __DIR__ . '/../lib/...'`.

**Assertion Library:**
- None. A hand-written `check()` helper is defined in every test file:
```php
$pass = $fail = 0;
function check(string $name, bool $ok, string $detail = ''): void
{
    global $pass, $fail;
    $ok ? $pass++ : $fail++;
    echo ($ok ? '  ✔ ' : '  ✘ ') . $name . ($ok || $detail === '' ? '' : " → $detail") . "\n";
}
```
The `$detail` argument is printed only on failure, so pass the expected-vs-actual dump (for example `json_encode($r)`) as the fourth argument.

**Test files in the repo:**

| File | Scope | Notes |
|------|-------|-------|
| `vps/dashboard/tests/unit.php` | VPS Portal: validation, SSH transport, `vpsctl` (run via fake ssh), apps, monitoring, backups, CI key, local jobs | ~340 lines, roughly 150 checks. Uses real `python3`, `ssh-keygen`, `tar`, `bash -n`. |
| `vps/dashboard/tests/fake-ssh` | Bash stand-in for `ssh`, not a test by itself | Used through `VPSPORTAL_SSH`. |
| `wsl/tests/unit.php` | Dev Portal: log tailing (`tailNew`), nginx counting, Laravel log parsing, alerts in a temp SQLite DB | Requires `DEVPORTAL` constant. |
| `wsl/tests/unit-devtools.php` | Dev Portal: hosts file parsing, project tasks, port classification, disk cleanup scripts | Sandboxes `$HOME` with a temp dir. |
| `wsl/tests/smoke.sh` | Dev Portal running instance (read-only HTTP checks) | Needs the portal served at `https://portal.localhost` (override with `BASE=`). |

**Run Commands:**
```bash
php vps/dashboard/tests/unit.php      # VPS Portal unit tests (no VPS needed)
php wsl/tests/unit.php                # Dev Portal: log/alert unit tests
php wsl/tests/unit-devtools.php       # Dev Portal: hosts, projects, ports, disk
bash wsl/tests/smoke.sh               # Dev Portal: smoke test against a running portal (read-only)
php -l <file>                         # Syntax check one PHP file
bash -n <script.sh>                   # Syntax check one shell script
python3 -m py_compile vps/agent/vpsctl  # Compile vpsctl (creates __pycache__; remove it afterwards)
node --check <file.mjs>               # Syntax check a JS module (smoke.sh copies to .mjs first)
```
- Watch mode: not available.
- Coverage: not available (no coverage tool configured).
- The VPS unit test prints `Kết quả: N đạt, M lỗi` (N passed, M failed) and exits 1 if any check failed.

Note for the test runner: `vps/dashboard/tests/unit.php` writes to `sys_get_temp_dir()` and deletes it at the end. A test failure that calls `exit` early (rare) leaves the temp dir behind. Also, `php -l`/`node --check` are used by `wsl/tests/smoke.sh`, so they must be on `PATH`.

## Test File Organization

**Location:**
- Tests live in a `tests/` directory next to the app they cover: `vps/dashboard/tests/`, `wsl/tests/`. They are separate from the code, not co-located with source files.
- The VPS test reaches the agent through relative paths (`__DIR__ . '/../../agent/vpsctl'`) and the fake ssh (`__DIR__ . '/fake-ssh'`).

**Naming:**
- `unit.php` is the main entry for each app. Extra suites use descriptive names (`unit-devtools.php`). Shell smoke checks use `smoke.sh`.

**Structure:**
```
vps/
├── agent/vpsctl                 # tested through the dashboard test, not directly
└── dashboard/
    ├── lib/*.php                # required by tests/unit.php
    └── tests/
        ├── unit.php             # PHP test runner (CLI only)
        └── fake-ssh             # ssh stand-in
wsl/
├── lib/*.php
└── tests/
    ├── unit.php
    ├── unit-devtools.php
    └── smoke.sh
```

## Test Structure

**Suite Organization:**
Each file is a flat sequence of sections. A section starts with a printed header `echo "▶ <Vietnamese title>\n";` followed by `check()` calls. Example from `vps/dashboard/tests/unit.php`:
```php
echo "▶ Lưu danh sách server\n";
check('lưu', serverSave($s) && server('lab-2gb')['host'] === '103.97.1.2');
check('file servers.json quyền 600', (fileperms("$tmp/servers.json") & 0777) === 0600);
```
Keep this shape: `▶` header per feature area, Vietnamese check names that state the expected behavior, and one assertion per `check()` (combine with `&&` only when they describe a single behavior).

**Setup pattern (sandbox):**
Every suite creates a temp directory and points the app at it through environment variables before requiring the libs:
```php
$tmp = sys_get_temp_dir() . '/vpsportal-test-' . bin2hex(random_bytes(4));
mkdir($tmp, 0700, true);
putenv("VPSPORTAL_DATA=$tmp");
putenv('VPSPORTAL_SSH=' . __DIR__ . '/fake-ssh');
define('VPSPORTAL', 1);
define('VPSPORTAL_TEST', 1);
require __DIR__ . '/../lib/bootstrap.php';
```
- WSL equivalent: `$dir = sys_get_temp_dir() . '/dp-unit-' . bin2hex(random_bytes(4));` and `$HOME = $tmp;` set before the first `cfg()` call, with `settings.json` written into `$tmp/.devportal/`.
- Use `putenv('NAME')` (no `=`) to unset a variable after a section (for example `putenv('VPSCTL_STATE');`).

**Teardown pattern:**
- End of file: `exec('rm -rf ' . escapeshellarg($tmp));` (VPS) or `exec('rm -rf -- ' . escapeshellarg($tmp));` (WSL devtools).
- `wsl/tests/unit.php` removes files with `array_map('unlink', ...)` and then `@rmdir` for each directory level, because it builds the tree by hand.
- Create files with `0700` and never write real secrets into the temp dir (test keys are generated with `ssh-keygen -N ''`).

**Exit code:**
```php
echo "\nKết quả: $pass đạt, $fail lỗi\n";
exit($fail ? 1 : 0);
```
Always finish a new test file with this summary and exit code so the failure is visible to scripts.

## Mocking

**Framework:** none. Mocking is done by substitution at the process boundary, not by mock objects.

**Patterns:**

1. **Fake ssh binary** (`vps/dashboard/tests/fake-ssh`). The dashboard runs `ssh` through `sshBin()`, which reads `VPSPORTAL_SSH` only in CLI mode. The fake:
   - records its argv to `$FAKE_SSH_LOG` when set (used to assert `ControlMaster=no` and `--`);
   - behaves according to `FAKE_SSH_MODE`: `ok` (default), `denied` (exit 255 with the permission-denied text), `refused` (connection refused text), `slow` (sleep 30, to test timeouts);
   - for the remote command, strips the `'sudo' '-n' '/usr/local/bin/vpsctl'` prefix and runs the repo's `vpsctl` with `python3` instead. Any other command is rejected with exit 1.
   Switch modes inside a test with `putenv('FAKE_SSH_MODE=denied');` and reset with `putenv('FAKE_SSH_MODE=ok');`.

2. **Fake remote state.** The VPS test points `vpsctl` at temp directories by environment variable instead of mocking functions:
   - `VPSCTL_STATE` (state dir with `jobs/`, `alert.json`, metrics),
   - `VPSCTL_APPS_ROOT` (apps tree),
   - `VPSCTL_BACKUP_ROOT` (backup store),
   - `VPSCTL_CI_AK` (replacement `authorized_keys`),
   - `VPSCTL_DRYRUN=1` (prints the commands instead of running them).
   Use `VPSCTL_DRYRUN=1 python3 <agent> _run <jobId> <command> <args>` to check what a privileged command would do without touching the system.

3. **Simulated sshd for forced commands.** `vps/dashboard/tests/unit.php` reads the `command="..."` option from the generated `authorized_keys` line, substitutes the sudo prefix with the local `vpsctl`, and runs it through `proc_open(['bash', '-c', ...])` with `SSH_ORIGINAL_COMMAND` set. This verifies the CI key cannot run anything besides `buildenv` / `deploy <sha>`.

4. **Fake commands by PATH or subprocess:** not used. Tests call real `python3`, `tar`, `ssh-keygen`, `sleep`, and `sh -c`. Keep the test environment minimal and avoid features that do not exist on Ubuntu/WSL.

5. **Time:** tests do not mock the clock. Use fixed job ids (`20261211-120000-abcd`) and monotonic timing (`mono()`) for timeout assertions (`runArgv` / `runDetached` must stop within the limit with exit code 124).

**What to Mock:**
- The `ssh` transport (always through `fake-ssh`).
- Paths that are root-owned on a real VPS (`/etc/...`, `/usr/local/bin/vpsctl`) via `VPSCTL_STATE`, `VPSCTL_APPS_ROOT`, `VPSCTL_BACKUP_ROOT`, `VPSCTL_CI_AK`, `VPSCTL_DRYRUN`.
- Network-dependent behavior (GitHub CI, Telegram alerts). The tests only check generated text (for example `ciWorkflow()` output, and the Telegram token is masked on read).
- `HOME` for the WSL devtools suite.

**What NOT to Mock:**
- Input validation (`serverValidate`, `RE_*` regex checks, `remoteCommand` quoting). These are tested with real values and hostile payloads.
- `vpsctl` logic itself: the suite runs the real `vpsctl` through the fake ssh, so changes are checked end to end.
- Python syntax and bash syntax of agent scripts (`py_compile`, `bash -n`).

## Fixtures and Factories

**Test Data (inline arrays, no fixture files):**
```php
$spec = ['name' => 'demo', 'domain' => 'demo.example.com', 'repo' => 'git@github.com:o/r.git', 'static' => 'web/dist',
    'proxy' => ['/api/'], 'health' => '/health', 'shared' => ['api/.env'],
    'python' => ['dir' => 'api', 'version' => '3.12', 'requirements' => ['requirements.txt'], 'cmd' => 'main.py --port ${PORT}', 'env_file' => 'api/.env'],
    'build' => ['dir' => 'web', 'cmd' => 'pnpm run build', 'out' => 'web/dist']];
```
- Build "bad" variants by merging with `array_replace($spec, $bad)` and then overriding one nested key. Loop over an array of bad payloads and check each one is rejected (`check('app-save chặn: ' . json_encode($bad), !$r['ok'], ...)`).
- Use reserved example domains (`example.com`) and placeholder hosts. Use fake token and key strings (`str_repeat('A', 35)`, `AAAA...` placeholders). Do not use real hosts, real repos, or real keys.

**Generated fixtures:**
- Archives: `$mk(['index.html', 'assets/a.js'])` builds a `.tar.gz` with Python `tarfile` (lets the test include hostile names such as `../../evil`).
- SSH keys: `ssh-keygen -q -t ed25519 -N '' -f $tmp/cik` for CI key tests.
- Backup files: created by `app-backup` itself, then reused by later steps (the test depends on order; keep the order).
- Log files: written directly (`file_put_contents($log, "1.0 a.test 200 0.010\n")`) to test tailing and logrotate behavior.
- SQLite: the WSL alert test uses a temp SQLite file (`wsl/tests/unit.php`, section "alerts (SQLite tạm)").

**Location:**
- No separate fixtures directory. All test data is created in `sys_get_temp_dir()` per run.

## Coverage

**Requirements:** None enforced. No coverage tool or threshold is configured.

**View Coverage:**
- Not available. To find untested functions, compare `grep -h '^function ' vps/dashboard/lib/*.php` with function names used in `vps/dashboard/tests/unit.php`.

**Known gaps (from the current test files):**
- `vps/dashboard/index.php` HTTP layer (token check, `Host`/`REMOTE_ADDR` guard, `?part=` and `?act=` routing) is not exercised. The tests call library functions and `vpsctl`, not the web entry.
- `vps/dashboard/assets/js/*.js` has no automated tests. `smoke.sh` only checks JS syntax (`node --check`).
- `wsl/lib/actions.php` (the `?act=` write handler) has no direct tests. `unit-devtools.php` covers `procs`, `projects`, `workspace`, `hosts`, `diskusage`, `laravel`, `nginx`, and `dbtools` helpers only in part.
- Real service side effects (`systemctl`, `nginx -t`, `apt-get`, `certbot`, GitHub Actions run, Telegram send) are only checked as generated text in dry-run mode.

## Test Types

**Unit Tests:**
- Most checks. Pure functions (parsers, validators, builders such as `ciWorkflow`, `hostsParse`, `tailNew`, `nginxCount`, `laravelNewErrors`) are called with literal inputs and compared with expected outputs.
- Shell builders are checked by string containment (`str_contains($dry, 'force-confold')`) or negative regex (`!preg_match('/^\$ apt-get install.*apache/mi', $dry)`).

**Integration Tests:**
- VPS suite runs the whole path `serverSave → vpsctl() → fake ssh → python vpsctl → JSON` in one process, including app upload, backup, backup sync, CI key install, and the forced-command shell. This is the main integration test. Run it after any change to `vps/agent/vpsctl`, `vps/dashboard/lib/*.php`, or `vps/dashboard/tests/fake-ssh`.
- WSL suite `unit-devtools.php` covers file-system based flows in a sandboxed `$HOME`.

**E2E Tests:**
- Not used. `wsl/tests/smoke.sh` is the closest: it calls the running WSL dashboard over HTTPS with `curl --resolve` and checks JSON shape with `php -r`. It is read-only and does not change the system.

## Common Patterns

**Dry-run checks for privileged operations:**
```php
$dry = (string) shell_exec("VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-abcd php-install 8.3 2>&1");
check('dry-run cài PHP: giữ cấu hình cũ (confold), không Apache, pool ondemand',
    str_contains($dry, 'force-confold') && str_contains($dry, 'php8.3-fpm') && !preg_match('/^\$ apt-get install.*apache/mi', $dry), $dry);
```
Pass `$dry` as the detail so a failure shows the generated commands.

**Rejection tests (security):**
```php
$r = vpsctl($s, ['status; id']);
check('chèn "; id" thành một tham số → bị từ chối', !$r['ok'] && ($r['error'] ?? '') === 'lệnh không hợp lệ', json_encode($r));
```
Prove the rejection by side effect when possible: create a marker path (`$tmp/pwn`) and assert it was not created.

**Async / background job tests:**
- Jobs are checked by writing the expected files (`<id>.json`, `<id>.log`, `<id>.exit`) and then calling `job-status <id> <offset>` to read the log from an offset (`$r['offset'] === strlen(...)`).
- Timeouts: `runArgv(['sleep', '5'], 1)` must return 124 in under 2.5 s, measured with `mono()`.
- Avoid `sleep` in tests except where the behavior depends on time (the backup retention test uses `sleep(1)` between runs so file names differ).

**Error Testing:**
```php
$thrown = false;
try { remoteCommand(["a\0b"]); } catch (InvalidArgumentException) { $thrown = true; }
check('chặn byte NUL', $thrown);
```
Use `try/catch` with the specific exception class. For `vpsctl` results, check `ok === false` and the Vietnamese `error` text.

**Permission checks:**
```php
check('file servers.json quyền 600', (fileperms("$tmp/servers.json") & 0777) === 0600);
```
Every test that writes a secret-bearing file (server list, alert config, authorized_keys, backup `.tar`) asserts its mode.

**Syntax checks inside tests:**
```php
exec('bash -n ' . escapeshellarg(__DIR__ . '/../bin/build-local.sh') . ' 2>&1', $o4, $c4);
check('bash -n build-local.sh', $c4 === 0, implode("\n", $o4));
```
Add a `bash -n` / `py_compile` check for every new shell script or agent file.

## Adding a New Test

1. Pick the file by app: `vps/dashboard/tests/unit.php` for VPS, `wsl/tests/unit.php` or `unit-devtools.php` for WSL. Create a new file only for a clearly separate feature (follow the `unit-devtools.php` pattern: its own `$tmp`, `check()`, summary, and exit code).
2. Add a `echo "▶ <Tên mục>\n";` header and use the `check()` helper. Keep check names in Vietnamese.
3. Sandbox everything: set `VPSPORTAL_DATA` / `VPSCTL_*` / `HOME` to temp directories before the first use. Never call the real `/usr/local/bin/vpsctl`, real `ssh`, `systemctl`, or `apt`.
4. For new VPS remote commands: add a success case, one rejection case per allowlist/regex, and a dry-run case when the command changes system files.
5. Clean up with `rm -rf` on the temp dir and remove any `__pycache__` created by `py_compile`.
6. Run the suite that you changed, then the other suites that load the same lib files (for example `ci.php` changes affect the VPS suite only; `bootstrap.php` changes affect both).

---

*Testing analysis: 2026-12-11*
