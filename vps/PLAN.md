# VPS Portal — kế hoạch

Quản lý 1 VPS nhỏ (Ubuntu, 2GB RAM) làm lab demo dự án cá nhân, theo mô hình FlashPanel:
**dashboard ở ngoài (local WSL hoặc hosting), SSH vào VPS để điều khiển**. Trên VPS không có web panel,
không mở thêm cổng: chỉ có sshd + một script quản trị + một cron thu số liệu.

## 1. Mục tiêu và giới hạn

- Một người dùng, 1 VPS (thiết kế sẵn để thêm server sau, nhưng không ưu tiên).
- Chạy đồng thời tối đa 1–2 app demo → **bật/tắt app theo nhu cầu** là tính năng cốt lõi, không phải phụ.
- Stack: Laravel/PHP, Vue (static build), Node, Python; MySQL, PostgreSQL, Redis.
- Cài thêm phiên bản: PHP (nhiều bản song song), Node, Python; MySQL/PostgreSQL theo phiên bản.
- Monitoring theo server, theo dịch vụ, theo từng app.
- Deploy bằng git.
- Không làm: mail server, DNS server, nhiều người dùng, phân quyền, billing.

## 2. Kiến trúc

```
 Dashboard (PHP, dùng lại code wsl/)        VPS (Ubuntu 22.04/24.04)
 ───────────────────────────────────        ─────────────────────────────────────────
 UI + API  ──ssh (ControlMaster)──►  user "panel"  ──sudo -n──►  /usr/local/bin/vpsctl
   │                                                              (allowlist lệnh, trả JSON)
   └ lưu: danh sách server, key, cache số liệu                    /var/lib/vpsctl/
                                                                  ├ apps/<app>.json   (khai báo app)
                                     cron mỗi phút ──► vpsctl collect ─► metrics/*.tsv (vòng 7 ngày)
                                                                  └ alerts → Telegram (không cần dashboard bật)
```

- **Một lần gọi = một kết nối SSH dùng lại** (`ControlMaster auto`, `ControlPersist 10m`): thao tác ~50–100ms thay vì 300–500ms.
- **`vpsctl status --json`** trả toàn bộ trạng thái trong một lần (server, service, app) → trang tổng quan chỉ cần 1 round-trip.
- **Job dài** (cài PHP, deploy, backup) chạy bằng `systemd-run --unit=vpsctl-job-<id>` trên VPS: rớt mạng vẫn chạy tiếp; dashboard đọc log theo `journalctl -u … -f` hoặc file log + offset (giống `startUserUnitJob` bên wsl).
- **Bảo mật**:
  - User `panel` chỉ có `sudo NOPASSWD: /usr/local/bin/vpsctl`.
  - Key ed25519 riêng của dashboard, khai báo trong `authorized_keys` với `restrict`.
  - Dashboard chỉ nghe localhost (khi đặt local), hoặc có đăng nhập + 2FA (khi đặt trên hosting).
  - `vpsctl` kiểm tra mọi tham số bằng regex/allowlist, giống `devctl` hiện tại.
- **Dashboard đặt ở đâu**:
  - Local WSL: dùng lại hạ tầng có sẵn (nginx, php-fpm, systemd --user).
  - Hosting: cần `exec`/`proc_open` và lệnh `ssh`. Shared hosting thường chặn → khi đó dùng `phpseclib` (thuần PHP, không cần ssh client).
  - Code viết qua một lớp `Transport` (exec ssh | phpseclib) để chạy được cả hai.

## 3. Ngân sách RAM 2GB

| Thành phần | RAM | Ghi chú |
|---|---|---|
| Ubuntu + sshd + journald | ~180MB | |
| nginx | ~10MB | |
| php-fpm mỗi phiên bản | ~15MB/master, worker 0 khi rảnh | `pm = ondemand`, `pm.process_idle_timeout = 30s` |
| MySQL 8 (tinh chỉnh) | ~200–250MB | `innodb_buffer_pool_size=128M`, `performance_schema=OFF` |
| PostgreSQL | ~40–80MB | `shared_buffers=64MB` |
| Redis | ~5–20MB | `maxmemory 64mb` |
| App Node / Python | 60–150MB mỗi app | |
| Phần thu số liệu | ~0 | cron + bash, chạy vài chục ms/phút |
| **Swap** | 2GB | bắt buộc; `vm.swappiness=10` |

→ **Dịch vụ nào không có app đang bật cần thì tắt.** Ví dụ chỉ demo app dùng Postgres thì MySQL được stop.
"Bật app X" tự start các dịch vụ app cần, "Tắt app" stop app và các dịch vụ không còn ai dùng.

## 4. Mô hình "app"

Mỗi app là một khai báo `/var/lib/vpsctl/apps/<app>.json`:

```json
{
  "name": "shop-demo", "type": "laravel",          // laravel | php | static | node | python
  "repo": "git@github.com:me/shop.git", "branch": "main",
  "domain": "shop.demo.example.com",
  "php": "8.3", "node": null, "python": null,
  "services": ["mysql", "redis"],                   // dịch vụ phụ thuộc
  "workers": ["queue"],                             // laravel: queue/schedule; python: celery…
  "env": "shared/.env",
  "enabled": true
}
```

- Mỗi app chạy bằng **user Linux riêng** (`app-shop-demo`), thư mục `/srv/apps/<app>/`:
  `releases/<thời điểm>/`, `current → releases/…`, `shared/` (.env, storage, uploads).
- Mỗi app một **systemd slice** `app-<name>.slice`. Mọi tiến trình của app đều nằm trong slice:
  - php-fpm pool riêng, chạy bằng `php8.3-fpm@<app>.service`, master riêng;
  - node/python server;
  - queue worker, scheduler (timer).

  → RAM/CPU theo app đọc thẳng từ cgroup (`memory.current`, `cpu.stat`): chính xác, gần như không tốn gì. Có thể đặt `MemoryMax` cho từng app để một app không làm sập cả VPS.
- nginx: file vhost sinh từ mẫu theo `type`:
  - `laravel`/`php`: fastcgi tới socket pool của app;
  - `static`: Vue build;
  - `node`/`python`: reverse proxy tới cổng của app.

## 5. Cài đặt phiên bản

| Thành phần | Nguồn | Song song nhiều bản |
|---|---|---|
| PHP 7.4–8.4 + extension | PPA ondrej/php | Có (dùng lại code `php-install`/`php-ext` của devctl) |
| Node | tải bản nhị phân chính thức vào `/opt/node/<ver>` | Có, mỗi app trỏ PATH tới bản của nó |
| Python | `uv` (quản lý cả bản Python lẫn venv, rất nhẹ) | Có |
| MySQL | MySQL 8.0/8.4 từ repo Oracle, hoặc MariaDB | **Một bản tại một thời điểm**, xem ghi chú |
| PostgreSQL | repo PGDG | Có (cluster theo phiên bản, mỗi cluster một cổng) |
| Redis | apt | Một bản |
| nginx | apt (hoặc repo nginx.org) | Một bản |

**Ghi chú MySQL:** chạy nhiều phiên bản MySQL song song chỉ hợp lý qua Docker (tốn thêm ~60–100MB cho dockerd), hoặc tarball chạy bằng `mysqld@<ver>` với datadir riêng (phức tạp). Đề xuất:
- mặc định một bản MySQL;
- cho phép "đổi phiên bản" có dump và restore tự động;
- Docker là tùy chọn bật sau nếu thật sự cần.

## 6. Deploy bằng git

1. Mỗi app có một **deploy key** riêng, do `vpsctl` sinh. Dashboard hiện public key để dán vào GitHub/GitLab.
2. **Deploy** = job trên VPS:
   - `git fetch` → checkout commit vào `releases/<ts>`;
   - symlink `shared/*` vào release;
   - chạy lệnh build theo loại app:
     - `laravel`: `composer install --no-dev`, `npm ci && npm run build` nếu có, `artisan migrate --force`, `optimize`;
     - `static`/`vue`: `npm ci && npm run build`;
     - `node`: `npm ci`, build;
     - `python`: `uv sync`;
   - chạy hook tùy chỉnh (`.deploy.sh` trong repo, nếu có);
   - đổi `current` (atomic), reload php-fpm pool / restart service / restart worker;
   - health check URL. Lỗi thì **tự rollback** về release trước.
   - Giữ N release gần nhất (mặc định 3, vì ổ nhỏ).
3. **Rollback** một cú nhấp. Lịch sử deploy gồm commit, người, thời gian, log, kết quả.
4. **Push-to-deploy** (tùy chọn, giai đoạn sau):
   - Vì không mở cổng mới, cách đơn giản nhất là GitHub Actions SSH vào VPS chạy `sudo vpsctl deploy <app>`, dùng key riêng có `command=` giới hạn.
   - Hoặc một location webhook nhỏ trong nginx có xác thực chữ ký.

**Build trên VPS 2GB:** `npm run build` của Vue/Vite có thể cần 500MB–1GB. Đề xuất:
- deploy tự dừng bớt các app khác khi RAM thấp, hoặc
- **build ở máy local** (WSL) rồi rsync `dist/` lên (lựa chọn "build local" cho app static/Vue).

## 7. Monitoring

- **Server:** CPU, load, RAM, swap, disk, network, uptime, cập nhật bảo mật đang chờ.
- **Dịch vụ:** trạng thái systemd, RAM (cgroup), số lần restart, cổng đang nghe. Có MySQL/PG connections, Redis memory.
- **App:**
  - RAM/CPU theo slice;
  - request, 5xx, thời gian phản hồi theo vhost (log nginx, dùng lại `nginxCount`);
  - health check HTTP;
  - lỗi Laravel log, `failed_jobs`;
  - tình trạng worker.
- **Lưu:** cron mỗi phút ghi TSV trên VPS, xoay vòng 7 ngày. Dashboard kéo về khi mở, lưu cache SQLite.
- **Cảnh báo:** chạy ngay trên VPS (cron), gửi Telegram. Không phụ thuộc dashboard có đang bật hay không.
  Các trường hợp: site down, RAM/disk cao, service chết, SSL sắp hết hạn, deploy lỗi.

## 8. Các phần khác

- **SSL:** certbot (HTTP-01) cho từng domain. Wildcard `*.demo.example.com` cần DNS-01 qua API, ví dụ Cloudflare: một cert dùng cho mọi app demo.
- **Database:** tạo DB/user theo app, backup theo lịch (gzip, giữ N bản), tải backup về local, restore. Dùng lại `dbtools`.
- **Bảo mật cơ bản khi khởi tạo VPS:** ufw (22/80/443), fail2ban, tắt SSH bằng mật khẩu, `unattended-upgrades`.
- **Logs:** xem nginx, php-fpm, app, worker, journal (dùng lại `proc-log`).
- **Terminal:** nút "Mở SSH" (Windows Terminal: `ssh panel@vps`, cd vào thư mục app). Dùng lại `openTerminal`.

## 9. Cấu trúc thư mục

```
vps/
├ agent/                    # cài lên VPS
│ ├ vpsctl                  # bash, allowlist, JSON output (như devctl)
│ ├ templates/              # nginx vhost, php-fpm pool, systemd unit/slice
│ └ bootstrap.sh            # khởi tạo VPS lần đầu (user panel, sudoers, swap, ufw, nginx…)
├ dashboard/                # PHP, dùng lại assets/ + lib/ của wsl/ (tách phần chung về shared/ khi ổn định)
│ ├ lib/transport.php       # exec ssh | phpseclib
│ ├ lib/servers.php, apps.php, deploy.php, metrics.php…
│ └ tests/
└ PLAN.md
```

## 10. Lộ trình

| Giai đoạn | Nội dung | Kết quả dùng được |
|---|---|---|
| **0. Nền** | `bootstrap.sh`, `vpsctl status --json`, Transport SSH + ControlMaster, thêm server trong dashboard | Thấy trạng thái VPS từ dashboard |
| **1. Dịch vụ** | Cài, bật, tắt nginx/PHP (nhiều bản)/MySQL/PG/Redis/Node/Python; tinh chỉnh RAM mặc định; xem log | Thay được aaPanel cho phần cài đặt |
| **2. App + deploy** | Khai báo app, user + slice + pool riêng, vhost, deploy key, deploy/rollback, .env, bật/tắt app | Đưa một app Laravel và một app Vue lên chạy |
| **3. Monitoring** | Cron thu số liệu, biểu đồ server/service/app, health check, cảnh báo Telegram | Biết app nào ăn RAM, nhận cảnh báo khi app chết |
| **4. SSL + DB** | certbot (hoặc wildcard DNS-01), DB/user theo app, backup/restore | Demo có HTTPS, có backup |
| **5. Mở rộng** | Push-to-deploy, build local + rsync, Python/Node worker, nhiều server, dashboard trên hosting | |

Mỗi giai đoạn: test bằng một VPS thật hoặc container/VM Ubuntu sạch (multipass/LXD trên WSL) trước khi đụng VPS lab.

## 11. Đã chốt (2026-12-11)

1. Dashboard chạy ở **local WSL** (https://vps.localhost, cùng nginx/php-fpm với Dev Portal); hosting để sau (lớp Transport giữ chỗ cho phpseclib).
2. Có domain riêng, DNS ở **Cloudflare** → giai đoạn 4 dùng wildcard `*.demo.<domain>` qua certbot DNS-01 (plugin cloudflare, API token chỉ quyền Zone:DNS:Edit).
3. MySQL **một phiên bản**; đổi phiên bản bằng dump/restore tự động.
4. VPS: **Ubuntu 22.04 LTS 64bit** (giống WSL → thử `vpsctl` ngay trong WSL được). VPS đang có dữ liệu: `bootstrap` **không được đụng** cấu hình/dịch vụ có sẵn, chỉ thêm user `panel`, sudoers, `vpsctl`.
5. Vue/Node: **build ở local rồi rsync lên** (giai đoạn 2); build trên VPS là tùy chọn sau, khi đủ RAM.

`vpsctl` viết bằng **Python 3.10** (có sẵn trên Ubuntu 22.04): JSON và kiểm tra tham số an toàn hơn bash; chỉ chạy khi được gọi nên không tốn RAM thường trực.

## 12. Tiến độ

### Giai đoạn 0 — xong phần code (2026-12-11), chưa chạy với VPS thật
- `agent/vpsctl` (Python): `ping`, `version`, `status` (OS, CPU/steal, RAM/swap, ổ đĩa, mạng, dịch vụ systemd + RAM, cổng đang nghe, phiên bản phần mềm, kiểm tra bảo mật SSH/ufw/swap/reboot). Thử trong WSL 22.04: ~0,3s.
- `agent/bootstrap.sh` (chạy trên VPS, root): user `panel` (khóa mật khẩu, key `restrict`), sudoers chỉ `vpsctl` (kiểm tra bằng `visudo -c`), cài `/usr/local/bin/vpsctl`. Không đụng dịch vụ có sẵn.
- `agent/install-remote.sh` (chạy ở WSL): tạo key dashboard, đẩy agent, chạy bootstrap bằng quyền SSH sẵn có, thử kết nối bằng user `panel`.
- `dashboard/`: https://vps.localhost (`install.sh`), SSH BatchMode + key/known_hosts riêng + ControlMaster (mở bằng `ssh -fN`, stderr ra file để không giữ pipe), hết giờ đo bằng đồng hồ đơn điệu (đồng hồ WSL bị nhảy ~41s). Trang server: KPI, dịch vụ, bảo mật, phần mềm, cổng; cache trạng thái khi mất kết nối.
- Test: `php dashboard/tests/unit.php` (ssh giả chạy vpsctl tại máy, 34 kiểm tra).

Việc còn lại của giai đoạn 0: chạy `install-remote.sh` với VPS thật, kiểm tra ControlMaster và `sudo -n` qua user `panel`.

### Giai đoạn 1 — phần code xong (2026-12-11), chờ triển khai lên VPS
VPS thật đang chạy **FlashPanel** (agent cổng 2022, supervisor, nginx 1.30.4, MySQL 8.0, Node 24, chưa có PHP-FPM/Redis/PostgreSQL; 1 CPU, swap 1,5GB).
Quyết định: **thay hẳn FlashPanel** nhưng **site đang chạy không được gián đoạn** → kiểm kê trước, chuyển dần, gỡ FlashPanel sau cùng (có xác nhận).

- `vpsctl` 0.3.0:
  - `inventory` (chỉ đọc): site nginx (phân tích `nginx -T`: server_name, root, proxy_pass/fastcgi_pass, SSL), supervisor, unit tự tạo, MySQL (DB + dung lượng + user), cron, chứng chỉ Let's Encrypt, user đăng nhập được, dấu vết FlashPanel (unit, tiến trình, thư mục, cổng).
  - `svc`: start/stop/restart/reload/enable/disable cho dịch vụ trong danh sách; nginx luôn `nginx -t` trước; ssh chỉ cho reload; reload báo lỗi nếu dịch vụ không hỗ trợ.
  - `logs`: journal theo dịch vụ, file log cố định (nginx, mysql, syslog, auth, fail2ban).
  - Job nền (`job-start/job-status/jobs`, unit `vpsctl-job-<id>`, log ở /var/lib/vpsctl/jobs, mỗi lúc một job apt): cài PHP 7.4–8.4 + extension, tối ưu pool PHP (ondemand), Redis (64MB), PostgreSQL 14–17 (PGDG, 64MB), Node (nodejs.org + SHA256, /opt/node/<ver>), uv, fail2ban (theo cổng SSH thật), cấu hình MySQL 2GB (**không tự restart**), swappiness, apt update.
  - apt luôn `--force-confold` + `NEEDRESTART_MODE=l`: không đổi cấu hình đang chạy, không tự restart dịch vụ.
- Dashboard: tab con Tổng quan (dịch vụ có nút Reload/Restart/Dừng/Log, xác nhận khi gây gián đoạn) · Cài đặt · Kiểm kê · Job (console theo dõi log theo offset, ghép đúng UTF-8).
- Test: 44 kiểm tra (thêm dry-run của bộ cài: không kéo Apache, MySQL không restart).

Tiếp theo: triển khai vpsctl 0.3.0 lên VPS → chạy Kiểm kê → lập danh sách chuyển site khỏi FlashPanel.

### Kiểm kê VPS thật (2026-12-11, vpsctl 0.3.4)
- Site thật: **mailchecker.dqlab.org** — frontend tĩnh `/home/mailchecker/pokemon_mail_checker/frontend/dist` + API Python (unit `mail-checker-api`, user `mailchecker`, venv, 127.0.0.1:8088), MySQL `mail_checker` (user `mail_checker@127.0.0.1`), Let's Encrypt (certbot plugin nginx, certbot.timer chạy).
- FlashPanel: `flashpanel.service` (root, cổng 2022 mở công khai + ufw cho phép), site nginx `l5xe5sbga0ca2t.flashpanel.link` → localhost:2022, sudoers.d/nginx + supervisor cho user `flashpanel` (user không còn tồn tại), `/root/.flashpanel` không còn; **tiến trình đang chạy từ `/tmp/vCddTbcS/agent/flashpanel` (đã xóa)** từ 2026-08-05, cha là systemd.
- User `bibabibo` (uid 997): **của chủ VPS**, không đụng tới.
- Kho apt: nginx.org, nodesource (node 22.x; node hệ thống 24).
- SSH: root đăng nhập bằng mật khẩu đang bật, 53 lần sai/24 giờ.

### Gỡ FlashPanel + siết SSH (2026-12-11, vpsctl 0.4.0)
- Job `flashpanel-remove`: đo mã HTTP site trước/sau (gọi thẳng nginx local) · lưu bản sao file chạy của agent (0400) + SHA256 · disable/stop unit · chuyển site nginx `*.flashpanel.link` ra backup, `nginx -t` lỗi thì trả lại · reload nginx · xóa ufw 2022 · chuyển sudoers.d chỉ chứa dòng `flashpanel ` · `visudo -c`.
  - Kết quả: mailchecker 200 → 200 (từ ngoài cũng 200), cổng 2022 đóng, ufw còn 2018/80/443. Backup ở `/var/lib/vpsctl/backup/flashpanel-20261211-012543/`.
  - Agent: SHA256 `b70dbb5acb07034ada7a032ac6a6b2df68a6ef7abe8b6396be2effb6973e2c59`, 30 965 313 byte.
- Job `ssh-harden`: chỉ chạy khi sshd_config Include `sshd_config.d/*.conf`, root có key và đã đăng nhập bằng key trong 7 ngày · ghi `sshd_config.d/00-vpsportal.conf` (PasswordAuthentication no, KbdInteractive no, PermitRootLogin prohibit-password) · `sshd -t` + `sshd -T` kiểm giá trị hiệu lực, sai thì hoàn tác · reload ssh.
  - Đã thử kết nối MỚI bằng key (root, panel): OK; đăng nhập mật khẩu bị từ chối.
- fail2ban: jail sshd cổng 2018, 5 lần/10 phút → cấm 1 giờ.
- Lưu ý: kernel đang chạy 6.5.0-27, gói đã cài 6.8.0-136 → cần reboot khi tiện (chưa làm); 206 gói chờ nâng cấp.

### Giai đoạn 2 — app + deploy (2026-12-11, vpsctl 0.5.4)
Chốt: chuyển mailchecker sang cấu trúc chuẩn · loại app trước: Python + Static/Vue · SSL bằng certbot từng domain · app thử là repo mailchecker.

- **Khai báo app** (`/var/lib/vpsctl/apps/<app>.json`, gửi qua stdin `app-save`, vpsctl kiểm tra từng trường): domain, repo/branch, `static` (thư mục build), `proxy` (location chuyển vào Python), `python{dir,version,requirements,cmd có ${PORT},pythonpath,env_file}`, `shared` (file giữ qua các release), `build{dir,cmd,out,env_files}` (build ở local), `adopt{from,unit,vhost}` (chuyển app có sẵn), `memory_max`, `keep`. Mỗi app một cặp cổng (8100/8101, 8102/8103…).
- **Thư mục**: `/srv/apps/<app>/{repo.git, releases/<ts>-<sha7>, shared/, run/<rel>.env, current}`. Release = `git archive` (không có .git), file `shared` nối bằng symlink, venv riêng từng release (uv, cache hardlink → nhanh).
- **Python**: uv + Python do uv quản lý ở `/opt/uv/python` (không dùng python hệ thống). Khi tạo release, **ràng buộc phiên bản theo các gói của bản đang chạy** (`-c`), để phụ thuộc gián tiếp không tự nhảy bản; xung đột thì cài lại không ràng buộc + cảnh báo. `app-pydiff` so gói giữa hai bản.
- **Unit**: mẫu `app-<app>@<release>.service`, `Slice=app-<app>.slice` (RAM theo app = cgroup), `EnvironmentFile` = `run/<rel>.env` (PORT) + `.env` trong shared, `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full`, `MemoryMax` tùy chọn.
- **Kích hoạt không gián đoạn**: bản mới chạy ở cổng còn lại → health → ghi vhost `sites-available/vpsportal-<app>.conf` (upstream theo cổng, root theo release) → `nginx -t` → reload → đo lại site; mã 5xx/000 thì trả vhost cũ + dừng bản mới. Bản cũ dừng sau 30s (`systemd-run --on-active`). Giữ `keep` release, rollback = kích hoạt release cũ.
- **Build frontend ở local**: dashboard lấy file env công khai (`app-buildenv`, chặn biến giống bí mật), chạy `bin/build-local.sh` bằng `systemd-run --user` (clone https qua `gh auth`, checkout đúng sha, pnpm/npm ci, build, tar.gz) → `app-upload` (stdin, chặn `..`/symlink, cần index.html).
- **Dashboard**: tab App (danh sách + RAM, Deploy, Chi tiết: deploy key, release/rollback, Khởi tạo, SSL, Dọn unit cũ; Log: journal / nginx access / error; Bật/Tắt; khai báo JSON + "Tạo từ unit đang chạy").
- Test: 63 kiểm tra.

**Chuyển mailchecker (2026-12-11):** release `20261211-015137-7c4fb99` (đúng commit đang chạy, giữ bản build frontend đang phục vụ, Python 3.11.0rc1 → 3.11.18, gói giống hệt + `redis` theo requirements). Cổng 8100, `/` và `/health` 200 suốt quá trình, unit cũ `mail-checker-api` đã dừng + disable (file unit còn, chờ "Dọn unit cũ"). `certbot renew --dry-run` OK với vhost mới. Vhost cũ ở `/var/lib/vpsctl/backup/app-mailchecker-*/`. Thư mục cũ `/home/mailchecker/pokemon_mail_checker` (~900MB) giữ nguyên.
Đã thử trọn chuỗi build local → tải lên (release `20261211-015431-7c4fb99`, chưa kích hoạt).

Còn lại:
- Thêm deploy key vào GitHub (repo → Settings → Deploy keys) để deploy lấy code từ GitHub thay vì bản cũ trên máy.
- Sau vài ngày ổn định: "Dọn unit cũ", rồi xóa thư mục cũ (cần xác nhận).
- Giai đoạn 3: monitoring (số liệu theo slice, health check định kỳ, cảnh báo Telegram).

### Giai đoạn 3 — giám sát + cảnh báo (2026-12-11, vpsctl 0.6.3)
- Deploy key mailchecker đã thêm: release lấy code từ GitHub. App đã chuyển xong thì không lấy thêm từ thư mục cũ nữa.
- **Thu số liệu**: `vpsctl-collect.timer` (giây 05 mỗi phút) chạy `vpsctl collect` (oneshot, Nice=10, IO idle, ~85 ms trên VPS):
  - server: CPU/steal, load, RAM/cache/swap, ổ /, mạng; dịch vụ + slice app + unit app trong MỘT lần `systemctl show` (RAM, CPU từ CPUUsageNSec, trạng thái, số lần restart);
  - log nginx của app (đọc phần mới theo inode + offset, chịu được logrotate): request, 4xx, 5xx, thời gian xử lý TB/max (log_format `vpsportal` có `rt=$request_time`, file `conf.d/vpsportal-logformat.conf`); bỏ request của chính health check (UA `vpsportal-health`);
  - health check qua nginx (`--resolve` 127.0.0.1, https nếu có cert).
  - Lưu `metrics/<ngày UTC>.jsonl` (một dòng/phút), giữ 8 ngày. `metrics <1h|6h|24h|7d>` gộp theo bước 1/2/5/30 phút.
- **Cảnh báo** (chạy ngay trên VPS, không cần dashboard): RAM trống thấp (5 phút), swap cao (10 phút), ổ đầy, CPU cao (15 phút), app không phản hồi (n phút), tiến trình app dừng, dịch vụ đang bật mà dừng/failed (unit oneshot chỉ tính failed), chứng chỉ sắp hết hạn (đo mỗi giờ), job lỗi (báo một lần). Báo khi bắt đầu, nhắc lại sau n giờ, báo khi hồi phục. Telegram gửi lỗi thì giữ hàng đợi gửi lại phút sau. Cấu hình `alert.json` (0600, token che khi đọc), nhật ký `metrics/alerts.jsonl`.
- **Dashboard**: tab Giám sát — bảng tình trạng app (health, phản hồi, request/phút, 4xx, 5xx, xử lý TB, RAM, CPU, tiến trình), 8 biểu đồ uPlot (mỗi biểu đồ một đơn vị, màu theo thực thể cố định, nút "Bảng" xem số liệu dạng bảng), cảnh báo đang lỗi + gần đây + form cấu hình + gửi thử.
- Test: 68 kiểm tra (thêm metrics, alert-config). Đã chụp màn hình sáng/tối bằng Chromium headless kiểm tra bố cục.

Còn lại: điền bot token + chat ID Telegram trong tab Giám sát rồi bật gửi.

### Giai đoạn 4 — database + backup/restore (2026-12-11, vpsctl 0.7.1)
- SSL đã có từ giai đoạn 2 (certbot từng domain); giai đoạn này làm DB + backup.
- **Database theo app**: khai báo `databases: [{engine: mysql|pgsql, name, user}]`. Job `app-db-create` tạo DB + user (`@localhost` và `@127.0.0.1`, mật khẩu ngẫu nhiên), ghi thông tin kết nối vào `shared/.vpsportal-db.env` (0600). DB đã có thì giữ nguyên. Chặn tên trùng DB hệ thống.
- **Backup** (`app-backup`, `backup-all`): một file `/var/backups/vpsportal/<app>/<app>-<ts>.tar` gồm `manifest.json`, dump DB (`mysqldump --single-transaction` gzip / `pg_dump -Fc`), `shared.tar.gz`; kèm `.sha256`. Giữ 7 bản thường + 3 bản "trước restore". Lịch: `vpsctl-backup.timer` 03:30 giờ Việt Nam (`OnCalendar ... Asia/Ho_Chi_Minh`), job lỗi → cảnh báo Telegram có sẵn.
- **Restore** (`app-restore <app> <file> all|db|shared`): kiểm SHA256 + mục trong tar → backup trạng thái hiện tại (`-pre`) → dừng tiến trình Python → MySQL: xóa DB rồi nạp lại (không sót bảng tạo sau) → chép lại file shared → chạy lại app + health.
- **Kéo về máy**: dashboard tự kéo bản mới về `~/.vpsportal/backups/<server>/<app>/` khi mở trang (kiểm SHA256, giữ 30 bản); nút "Kéo về máy". `backup-put` đưa một bản ở máy lên VPS (khôi phục sang VPS mới).
- **Xóa app** (`app-delete keep-db|drop-db`): gỡ unit, vhost, thư mục, user; bản backup luôn giữ lại.
- Thử trên VPS: backup mailchecker (dump đủ 12 bảng, site 200 suốt); app tạm `baktest` + DB `vpsportal_baktest`: đưa lên bản backup dựng sẵn có dữ liệu, restore, backup lại để đối chiếu dữ liệu đúng, restore về bản gốc (bảng thừa bị xóa), rồi xóa app kèm DB.
- Test: 90 kiểm tra (thêm backup thật ở máy, backup-get/put qua ssh giả, đồng bộ về máy, dọn bản cũ).

Còn lại: thư mục `/var/backups/vpsportal/baktest` (bản backup của app thử, ~70 KB) vẫn còn trên VPS — xóa tay khi tiện. Dọn unit cũ `mail-checker-api` và thư mục mailchecker cũ.

### Giai đoạn 5 — push-to-deploy bằng GitHub Actions (2026-12-11, vpsctl 0.8.1)
- Chốt: chỉ làm push-to-deploy (worker, Laravel/Node, dashboard trên hosting để sau). Cách: GitHub Actions build + SSH; lỗi → giữ bản cũ + Telegram.
- **Key CI theo app**: dashboard sinh key ed25519 ở máy, gửi public key lên (`ci-key <app> on`), private key đi thẳng vào GitHub secret bằng `gh` rồi bị xóa (không lưu ở máy hay VPS). Trên VPS key nằm trong `authorized_keys` của `panel` với
  `restrict,command="sudo -n /usr/local/bin/vpsctl ci <app> \"$SSH_ORIGINAL_COMMAND\""` → chỉ chạy được `buildenv` (tar.gz file env công khai) và `deploy <sha 40>` cho đúng app đó. Ghi lại `authorized_keys` luôn giữ key dashboard (thiếu thì từ chối, tránh khóa ngoài).
- **`ci <app> deploy <sha>`**: nhận tar.gz bản build qua stdin → job `app-ci-deploy` (fetch, commit phải nằm trên nhánh deploy, chuẩn bị release, gắn bản build, kích hoạt blue/green + health) → in log job ra Actions tới khi xong; rớt kết nối thì job vẫn chạy. Khóa job theo app (không chạy chồng với deploy từ dashboard).
- **Workflow** sinh từ khai báo + repo (lockfile, .nvmrc): checkout → ssh config từ secrets `VPS_HOST/VPS_PORT/VPS_SSH_KEY/VPS_KNOWN_HOSTS` (kiểm host key, không tin mù) → setup-node + corepack → `ssh vps buildenv | tar -x` → install + build → `tar | ssh vps deploy $GITHUB_SHA`. Concurrency theo app.
- **Cảnh báo job lỗi** kèm 4 dòng log cuối (bỏ dòng lệnh).
- **Dashboard**: App → Chi tiết → Push-to-deploy: bật (gh / chép tay), đổi key, tắt, xem workflow, lần deploy cuối. Xóa app thì gỡ luôn key CI.
- Thử thật: mailchecker — key + 4 secrets bằng gh, push workflow (commit `716a1ae`) → Actions 1m20s, VPS chuyển 8100 → 8101, site 200 suốt. Thử nhánh lỗi (commit không có trên main) → dừng trước khi đụng site, Telegram gửi được.
- Test: 114 kiểm tra (thêm ci-key, chèn lệnh qua SSH_ORIGINAL_COMMAND mô phỏng sshd, buildenv, workflow YAML hợp lệ, ciEnable).

Còn lại: actions/checkout@v4 + setup-node@v4 chạy trên Node 20 (GitHub đang ép lên Node 24, chỉ là cảnh báo) — đổi sang v5 khi tiện.
