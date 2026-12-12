# Phase 1: Cleanup and agent foundation - Pattern Map

**Mapped:** 2026-12-12
**Files analyzed:** 15 (new/modified)
**Analogs found:** 14 / 15 (all analogs are git-tracked under `vps/`; line numbers are from committed vpsctl 0.8.2, verified live this session)

Ghi chú: `.planning/codebase/` đã cũ; mọi dòng dẫn bên dưới đọc từ source thật. vpsctl là single-file, stdlib-only (quyết định D, không tách file).

## File Classification

| New/Modified File | Role | Data Flow | Closest Analog | Match |
|---|---|---|---|---|
| `vps/agent/vpsctl` : `load_spec`/`spec_upgrade` (thay `app_spec` 1459, `all_specs` 2334, `cmd_apps`, `cmd_app_save`, `app_validate`) | utility | transform | `app_spec()` vpsctl:1459-1465 | exact (in-place refactor) |
| `vps/agent/vpsctl` : `try_lock`/`config_lock` + sửa `cmd_job_start` 888-909, `cmd__run` 3560 | utility/middleware | request-response | `cmd_job_start` vpsctl:888-909 (+ `running_jobs` 880) | role-match |
| `vps/agent/vpsctl` : `ConfigTxn` (nginx/php-fpm guarded write) | utility | file-I/O | `nginx_test()` 745 + `job_php_tune` 1045 + `job_app_activate` 2054 (undo list) | role-match |
| `vps/agent/vpsctl` : `run_capped` (+ `as_user` 1609 thành wrapper) | utility | request-response | `as_user()` vpsctl:1609-1614 | exact |
| `vps/agent/vpsctl` : `preflight()` trong `job_app_activate`/`job_app_prepare` | utility | transform | `meminfo()` 102 + `unit_mem()` 1625 | partial |
| `vps/agent/vpsctl` : `cmd_leftovers`, `cmd_trash_list`, job `leftover-trash`/`trash-restore`/`trash-purge`, `trash_purge_expired` | service | batch / file-I/O | `job_app_adopt_cleanup` 2223 + `backup_move` 1199 + `job_flashpanel_remove` 1206 + `make_backup` 2953 | role-match |
| `vps/agent/vpsctl` : `agent_caps()` + `cmd_version`/`cmd_status` | controller | request-response | `cmd_version` vpsctl:3711 | exact |
| `vps/agent/vpsctl` : `git_info` fsmonitor fix (3592) | utility | request-response | itself | exact |
| `vps/agent/tests/test_agent.py`, `test_golden.py`, `golden/*.txt` | test | transform | `vps/dashboard/tests/unit.php` (DRYRUN + env overrides) | role-match (đổi ngôn ngữ) |
| `vps/dashboard/tests/chain.test.mjs` | test | event-driven | none in repo (RESEARCH node:test skeleton) | no analog |
| `vps/dashboard/tests/unit.php` (append gọi unittest + node --test) | test | batch | itself, cuối file (`exec('python3 -m py_compile …')`) | exact |
| `vps/dashboard/assets/js/apps.js` (CORE-08 `srv` capture) | component | event-driven | itself: `waitJob`/`vpsJob`/`deployChain` 228-290 | exact |
| `vps/dashboard/assets/js/manage.js` (mục "Còn sót" + Thùng rác trong `renderInventory`) | component | request-response | `renderInventory` + `sec()` manage.js:308-372 | exact |
| `vps/dashboard/assets/js/app.js` / `core.js` (`agentInfo`, `visibleTypes`, cảnh báo agent cũ) | component | request-response | `app.js:140-156` (#srv-banner, menu server) | role-match |
| `vps/dashboard/index.php` (`?part=leftovers`, `?part=trash`) + `lib/transport.php` procEnv | route | request-response | `case 'inventory'` index.php:76-82; `procEnv` transport.php:~88 | exact |
| `.planning/PROJECT.md` | config/doc | - | - | n/a (sửa tay Active -> Validated) |

## Pattern Assignments

### Spec loader (`load_spec`, CORE-02)
**Analog:** `app_spec()` vpsctl:1459-1465 (điểm đọc chính; thay 8 chỗ đọc thô: `app_spec`, `all_specs` 2334, `cmd_apps` ~1649, `cmd_app_save` ~1675, `app_validate` port scan ~1449).
```python
def app_spec(name):
    if not RE_APP.match(name or ""):
        raise Fail("tên app không hợp lệ")
    f = APPS_DIR + "/" + name + ".json"
    if not os.path.isfile(f):
        raise Fail("không có app " + name)
    return json.loads(read(f))
```
Giữ nguyên chữ ký `app_spec(name)` và `Fail(...)` tiếng Việt; chèn `spec_upgrade()` (pure, không ghi) + `strict` (từ chối `schema > SPEC_SCHEMA`). Skeleton ở RESEARCH "Spec loader skeleton". Lần save đầu ghi `<app>.json.v1.bak` (glob `*.json` không khớp).

### Locks (CORE-05)
**Analog:** `cmd_job_start` vpsctl:888-909. Mã hiện có cần tổng quát hoá:
```python
check, title, apt = JOB_KINDS[kind]
params = check(list(args[1:]))
if kind.startswith("app-"):
    for j in running_jobs():
        m = json.loads(read(job_paths(j)[1], "{}"))
        if m.get("kind", "").startswith("app-") and (m.get("params") or [None])[0] == params[0]:
            raise Fail("app %s đang có job chạy (%s): đợi xong" % (params[0], j))
if apt:
    busy = [j for j in running_jobs() if JOB_KINDS.get(json.loads(read(job_paths(j)[1], "{}")).get("kind", ""), (0, 0, False))[2]]
    if busy:
        raise Fail("đang có job dùng apt chạy (%s): đợi xong rồi chạy tiếp" % busy[0])
```
- Giữ tuple 3 phần `(check, title, heavy)` (đổi nghĩa `apt` -> `heavy`; JOB_KINDS khai ở 847, mở rộng bằng `JOB_KINDS.update({...})` như 2288, 2827, 3308, 3542).
- Thay vòng quét meta (racy) bằng `try_lock()` LOCK_NB probe (RESEARCH "Lock helper"), message "Đang có thao tác khác chạy (…)".
- Khoá thật lấy trong `cmd__run` (3560-3585), giữ tới `sys.exit`; KHÔNG lấy lại trong hàm job (không re-entrant).
- CI: `cmd_ci` gọi `cmd_job_start(["app-ci-deploy", …])` (~3485); đưa pre-check lên trước khi ghi `CI_DIR/<app>.upload.tar.gz` (~3476-3483).

### Config transaction (CORE-03)
**Analog:** `nginx_test()` vpsctl:745-748 + `write_file()` 975-987 (DRY-aware, ghi tmp + `os.replace`) + `job_php_tune` 1045-1056.
```python
def nginx_test():
    code, out = run(["nginx", "-t"], timeout=20, merge=True)
    if code != 0:
        raise Fail("nginx -t báo lỗi, không làm tiếp:\n" + out.strip()[-1500:])
```
```python
# job_php_tune: lỗi landmine, file vẫn ở lại khi -t hỏng
if os.path.exists("/usr/sbin/php-fpm" + v):
    sh(["php-fpm" + v, "-t"])
    sh(["systemctl", "reload", "php%s-fpm" % v], check=False)
```
`ConfigTxn.write` phải dùng `write_file` (để DRY log giữ dòng `▸ ghi …`) và `sh(["systemctl","reload",…])` (không bao giờ `restart`). Sites cần chuyển qua txn: `job_app_activate` 2100-2158, `job_app_ssl` 2206-2218, `job_monitor_install` 2785-2806, `job_app_delete` 2262-2269, `job_php_tune`, `cmd_svc` nginx 758-759 (chỉ lấy `config_lock`). Dùng `sh()`/`say()` thay vì `print` để golden log ổn định.

### Capped runner (CORE-04)
**Analog:** `as_user()` vpsctl:1609-1614.
```python
def as_user(user, argv, env=None, cwd=None, check=True):
    e = ["env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "LC_ALL=C.UTF-8", "HOME=" + (env or {}).pop("HOME", "/tmp")]
    e += ["%s=%s" % kv for kv in (env or {}).items()]
    return sh(["runuser", "-u", user, "--"] + e + argv, cwd=cwd, check=check)
```
Giữ nguyên khối `env -i … HOME` và chữ ký; chỉ đổi tiền tố `runuser -u user --` thành `systemd-run --wait --pipe --collect -p User= -p MemoryMax= -p MemorySwapMax=0 …` (RESEARCH "Capped runner"; không dùng `--quiet`). Các caller (`uv venv`, `uv pip install`, `uv sync` ~2003-2025) không đổi; dòng `uv` trong golden prepare sẽ đổi, review tay. `git_info` 3592: chạy bằng user chủ thư mục (qua `run_capped`) với tiền tố `GIT` cứng hoá + `--no-optional-locks`, bỏ `safe.directory`. Mọi lệnh git trên `APPS_ROOT/<app>/repo.git` (`git_fetch`, `job_app_prepare`, adopt/CI) đi qua `repo_git(repo)`: tiền tố `GIT = git -c core.hooksPath=/dev/null -c core.fsmonitor=false`, từ chối nếu app root / `repo.git` / `config` / `hooks` không do root sở hữu, là symlink hoặc group/world-writable. Fallback adopt: user cũ tạo bundle (`git bundle create … --branches HEAD`) qua `run_capped`, root chỉ fetch từ bundle; bỏ gitconfig-safe (Plan 01-06 Task 3). Đọc phiên bản venv từ `pyvenv.cfg`, không chạy `<venv>/bin/python --version` bằng root.

### Preflight (CORE-06)
**Analogs:** `meminfo()` vpsctl:102-112 (MemAvailable), `unit_mem()` 1625 (MemoryCurrent qua `unit_prop`).
```python
def unit_mem(unit):
    v = unit_prop(unit, "MemoryCurrent").get("MemoryCurrent", "")
    return int(v) if v.isdigit() else None
```
Đặt `preflight()` làm bước đầu của `job_app_activate` (2054) trước `site_probe`; thuần hàm `preflight_check(avail, free, need_mem, need_disk)` để test. DRY chỉ in một dòng cố định. Dùng công thức "extra instance" của RESEARCH Pattern 8, KHÔNG dùng `2 x MemoryMax`. Disk: `shutil.disk_usage(APPS_ROOT)`.

### Leftovers + trash (CLEAN-01..03)
**Analog chính:** `job_app_adopt_cleanup` vpsctl:2223-2240 (quy tắc `adopt.unit`/`adopt.from`, kiểm `is-active`, `daemon-reload`/`reset-failed`):
```python
ad = s.get("adopt") or {}
if not st.get("adopted") and not DRY:
    raise Fail("app chưa chuyển xong")
u = ad.get("unit")
if u:
    if run(["systemctl", "is-active", u])[1].strip() == "active" and not DRY:
        raise Fail(u + " vẫn đang chạy")
    f = "/etc/systemd/system/" + u
    if os.path.isfile(f):
        backup_move(f, BACKUP_DIR + "/app-%s-adopt" % name)
        sh(["systemctl", "daemon-reload"])
        sh(["systemctl", "reset-failed"], check=False)
```
**Move:** `backup_move()` 1199-1204 (mở rộng thành tar|gzip + manifest, `.part` -> `os.replace`):
```python
def backup_move(path, bdir):
    say("▸ chuyển %s → %s/" % (path, bdir))
    if not DRY:
        os.makedirs(bdir, mode=0o700, exist_ok=True)
        shutil.move(path, os.path.join(bdir, os.path.basename(path)))
```
**Probe trước/sau:** `site_code(domain)` 1190-1197 và mẫu `job_flashpanel_remove` 1206 (before/after, restore nếu xấu đi). **Pipeline nén:** Popen như `make_backup` 2953-2993 (`nice` pipeline). **Auto-purge:** gọi `trash_purge_expired()` trong `cmd_collect` 2601 (giới hạn 1 lần/giờ qua `MON_STATE`) và cuối `job_backup_all` 3046-3058 (try/except). **Quét /proc:** theo kiểu `proc_list()` 599-616. **Hằng:** `BAK_ROOT` 2840 (`VPSCTL_BACKUP_ROOT`). **Đăng ký:** `JOB_KINDS.update({...})` + `JOB_FUNCS` (3550-3556) + `COMMANDS` 3719, id trash khớp `^\d{8}-\d{6}-[A-Za-z0-9._-]{1,48}$`. Không gửi path từ dashboard, agent tự dò lại rule: quy tắc chung D-04 (`unit-orphan`, `vhost-orphan`: unit/vhost có WorkingDirectory/RootDirectory hoặc root/alias trỏ vào thư mục không app quản lý nào dùng) cùng các rule gán app (`unit-adopted`, `adopt-dir`, `orphan-backup`, `vhost-adopted`); ngoại lệ self-reference `adopt.*` của app chủ (Pitfall 10); guard "không bao giờ gắn cờ" app quản lý / gói hệ thống (dpkg) / `bibabibo` (Plan 01-07). Gỡ hoặc khôi phục vhost đi qua `ConfigTxn(nginx_test, "nginx")` dưới `config_lock` (`move_aside` + `apply`: nginx -t, trả lại + test lại khi lỗi, chỉ reload) (Plan 01-12). "Xoá ngay" của mục còn sót chỉ khi thùng rác không đủ chỗ, tên gõ xác nhận được agent kiểm lại (D-02, Plan 01-12).

### Version / caps (CORE-07)
**Analog:** `cmd_version` vpsctl:3711-3712.
```python
def cmd_version(args):
    return {"version": VERSION}
```
Mở rộng thành `return agent_caps()`; hợp nhất `schema/types/drivers` vào `cmd_status` (276-294). Bump `VERSION` (dòng 22) lên `0.9.0`. `types = ["static", "python"]`.

### Dashboard route `?part=leftovers|trash`
**Analog:** `index.php` `case 'inventory'` 76-82 (đã đọc):
```php
case 'inventory':
    $s = needServer((string) ($_GET['id'] ?? ''));
    $r = vpsctl($s, ['inventory'], 60);
    if ($r['ok']) { cachePut($s['id'] . '.inventory', $r + ['time' => time()]); out($r); }
    out(['ok' => false, 'error' => $r['error'] ?? 'lỗi', 'cached' => cacheGet($s['id'] . '.inventory')]);
```
Route mới đơn giản hơn: `needServer` + `out(vpsctl($s, ['leftovers'], 60))` như `case 'audit'`. Job chạy qua `case 'job'` POST có sẵn (index.php:226). `transport.php` `procEnv()` allowlist env test: `['FAKE_SSH_MODE','FAKE_SSH_LOG','VPSCTL_STATE','VPSCTL_APPS_ROOT','VPSCTL_BACKUP_ROOT','VPSCTL_CI_AK']`; thêm biến override mới (lock dir, unit dir, mem/disk) vào đây.

### UI "Còn sót" (manage.js)
**Analog:** `renderInventory` manage.js:333-372 + `sec()` 308:
```js
const sec = (title, count, status, html, open = false) => `<details class="sec"${open ? ' open' : ''}><summary><span class="sec-t">${title}</span>${count != null ? `<span class="muted small">${count}</span>` : ''}<span class="sec-s">${status || ''}</span></summary><div class="sec-b">${html}</div></details>`;
```
Thêm `${sec('Còn sót', n, tag(...), tbl([...], rows), n > 0)}` cùng `tbl()`/`none`/`esc()`/`tag()`. Nút dọn dùng `ask({title, body, impact:[path,size,tham chiếu], danger:true, ok:'Chuyển vào thùng rác'})` (core.js:75-105, `typed` cho "Xoá ngay"), rồi `post('job', {id: srv, kind, params})` và theo dõi bằng `trayAdd`/`followJob`. Capture `const srv = ctx.cur()` TRƯỚC `await ask(...)` (Pitfall 8). Chuỗi UI tiếng Việt.

### Server id capture (CORE-08, apps.js)
**Analog:** chính `apps.js`. Lỗi gốc:
```js
const sid = () => encodeURIComponent(ctx.cur());                      // line 9
async function vpsJob(kind, params) { const r = await post('job', { id: ctx.cur(), kind, params }); ... }   // ~249
const j = kind === 'local' ? await get('ljob', ...) : await get('job', `&id=${sid()}&job=${id}&off=${off}`); // waitJob ~236
const b = await post('app-build', { id: ctx.cur(), app: name, rel });   // 273
const u = await post('app-upload', { id: ctx.cur(), app: name, rel });  // 279
```
Sửa: `const srv = o.srv ?? ctx.cur()` ở đầu `deployChain`; `vpsJob(srv, kind, params)`, `waitJob(kind, id, srv)`; `finally` chỉ `loadApps()` khi `srv === ctx.cur()`. Mẫu "capture một lần" đã có ở `loadInventory` manage.js:297-302 (`const id = ctx.cur()` ... `if (id !== ctx.cur()) return;`). Áp dụng tương tự cho `apppage.js` (`deployChain`, `deleteDialog`, `saveSpec`) và `startJob`.

### Tests (CORE-01)
**Analog:** `vps/dashboard/tests/unit.php` (DRYRUN + env `VPSCTL_*`, helper `check($name,$ok,$detail)`, in `▶` nhóm, kết quả `N đạt, M lỗi`; cuối file có `exec('python3 -m py_compile … vpsctl')` và dọn `__pycache__`). Python harness: import vpsctl bằng `SourceFileLoader`, stub `has_cert`/`nginx_http2_on`, `m.DRY = True`, `redirect_stdout`, chuẩn hoá timestamp/tmp/`os.urandom` (RESEARCH "Golden harness"). Gắn vào gate duy nhất bằng cách thêm `check()` gọi `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s vps/agent/tests` và `node --test vps/dashboard/tests/` trước dòng `exec('rm -rf $tmp')`. Kế hoạch đầu tiên: chốt golden từ code CHƯA sửa.

## Shared Patterns

### Allowlist lệnh/job
**Source:** `COMMANDS` vpsctl:3719-3757, `JOB_KINDS` 847, `main()` 3760-3771 (trả `{"ok":False,"error":...}` khi `Fail`).
**Apply to:** mọi lệnh mới (`leftovers`, `trash-list`) và job kind mới; tham số kiểm bằng `check` (regex), PHP `RE_ARG` = `/^[A-Za-z0-9@._-]{1,64}$/` nên không thể gửi path.

### Lỗi và log job
**Source:** `Fail` 34, `say()` ~957, `sh()` 962-972 (in `$ argv`, DRY chỉ in), `cmd__run` 3560-3585 (`✔ Xong`, `✘ ...`, mã thoát 1/2).
```python
def sh(argv, check=True, env=None, cwd=None):
    say("$ " + " ".join(shlex.quote(a) for a in argv))
    if DRY: return 0
```
**Apply to:** mọi bước mới trong job; thông báo `Fail` bằng tiếng Việt; không in số liệu sống (RAM, size) khi DRY.

### Kiểm thử thay đổi
**Source:** `DRY` toàn cục + env `VPSCTL_STATE`, `VPSCTL_APPS_ROOT`, `VPSCTL_BACKUP_ROOT`. **Apply to:** mọi code agent mới phải chạy được dưới DRY và có override env cho đường dẫn.

### Ràng buộc bất biến
Chỉ `reload`, không `restart` nginx/php-fpm; không đụng user `bibabibo`; vpsctl stdlib-only, single-file; redeploy chỉ qua `bash vps/agent/install-remote.sh srv143`; mỗi lần xoá thật trên VPS cần chủ xác nhận trong chat (D-07).

## No Analog Found

| File | Role | Data Flow | Reason |
|---|---|---|---|
| `vps/dashboard/tests/chain.test.mjs` | test | event-driven | Repo chưa có test JS; dùng skeleton `node:test` + Proxy fake DOM trong RESEARCH "Node chain test" |
| `vps/agent/tests/*.py` (khung unittest) | test | transform | Chưa có test Python; chỉ có analog về ý tưởng (`unit.php`), dùng RESEARCH "Golden harness" |

## Metadata

**Analog search scope:** `vps/agent/vpsctl` (3769 dòng, grep + đọc theo đoạn), `vps/dashboard/{index.php,lib/transport.php,assets/js/{apps,manage,core}.js,tests/unit.php}`
**Tracked-source gate:** `git ls-files vps` xác nhận mọi path trên đều được git theo dõi (không có mirror).
**Pattern extraction date:** 2026-12-12
