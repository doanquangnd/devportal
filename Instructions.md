Bối cảnh: môi trường dev PHP/Laravel/Node trên WSL2 (Windows)
Người dùng và máy
Viết tiếng Việt. Windows + WSL2 Ubuntu (user doanquangnd). RAM 32GB, SSD NVMe Crucial P5 Plus 1TB.
Trong WSL: PHP, Laravel, Node.js, Vue, React. Trên Windows (không Docker): Java, Python, C.
Production: VPS Ubuntu. Dịch vụ phụ chỉ cần MySQL và Redis.
Code ở ~/ trong WSL (không dùng /mnt/c). Laravel ở ~/workspace/projects/laravel/<tên>, ví dụ site shofy.
Quyết định đã chốt
Giữ WSL2, bỏ Docker (đã gỡ Docker, Docker Compose và thành phần liên quan). Cài trực tiếp nginx, PHP-FPM 8.3 (PPA ondrej), MySQL, Redis, Composer, Node qua fnm, pnpm.
Lý do không bỏ hẳn WSL: native Windows chậm hơn 1.5-3 lần ở tác vụ nhiều file nhỏ, không có pcntl (Horizon/Octane), khác Ubuntu production.
Một khối nginx wildcard: ~/workspace/projects/laravel/<site>/public → https://<site>.test. HTTPS cục bộ bằng mkcert (~/.certs/test.pem, wildcard *.test; cần import rootCA.pem vào Windows).
nginx và PHP-FPM chạy bằng user doanquangnd (sửa nginx.conf và pool.d/www.conf) để tránh lỗi quyền socket.
DNS .test: dùng file hosts của Windows (một dòng cho mỗi site). dnsmasq + NRPT đã thử nhưng lỗi cổng 53, nên bỏ qua (có thể dọn: systemctl disable --now dnsmasq, xóa NRPT rule .test).
Tên site nên dùng chữ thường và dấu gạch ngang (shofy-web), tránh dấu gạch dưới trong hostname.
phpMyAdmin: bản tải chính thức ở ~/tools/phpmyadmin, domain pma.test, chỉ cho 127.0.0.1, đăng nhập bằng user MySQL dev/dev (không dùng root vì auth_socket).
Chọn hướng tự xây Dev Portal làm bảng điều khiển kiểu panel, thay vì aaPanel (aaPanel không hỗ trợ WSL2, tự chiếm stack, tốn RAM). Cockpit là phần bổ sung tùy chọn.
Cấu hình WSL đang dùng

.wslconfig: memory=8GB, processors=8, swap=2GB, networkingMode=mirrored, dnsTunneling=true, firewall=true, guiApplications=false, vmIdleTimeout=-1; [experimental] autoMemoryReclaim=gradual (nên thêm sparseVhd=true, autoProxy=true).
/etc/wsl.conf: systemd=true, automount metadata,umask=22,fmask=11, interop bật, [user] default=doanquangnd. Đã bỏ generateResolvConf=false (nếu không sẽ vô hiệu hóa DNS tunneling).

Sự cố đã giải quyết (để tránh lặp lại)
Không vào được từ điện thoại cùng wifi: do firewall=true (Hyper-V firewall chặn LAN). Sửa bằng New-NetFirewallHyperVRule / Set-NetFirewallHyperVVMSetting ... -DefaultInboundAction Allow, wifi đặt Private, dev server bind 0.0.0.0. Thay thế: Tailscale, adb reverse.
RAM vượt 8GB: phần vượt nằm ngoài vmmem (Windows, IDE, JVM...). Đã giảm sau khi dọn.
ext4.vhdx phình 150GB: dùng wsl --manage <distro> --set-sparse true, dọn cache và Docker. Đã giảm.
502 Bad Gateway: socket php8.3-fpm.sock thuộc www-data; sửa user/group/listen.owner/listen.group trong www.conf thành doanquangnd, restart php-fpm.
git clean báo Permission denied: file do container Docker cũ tạo thuộc root; sửa bằng sudo chown -R doanquangnd:doanquangnd <thư mục dự án>.
dnsmasq lỗi "Address already in use" (cổng 53 bị DNS tunneling của WSL chiếm); không dùng nữa.
Tiện ích đã viết (các file đã gửi)
~/bin/dev: script start|stop|restart|status|versions|update cho nginx, php8.3-fpm, mysql, redis.
Dev Portal (bản xem): một file index.php giám sát hệ thống, dịch vụ, cổng, MySQL, Redis, PHP, công cụ, site.
Dev Portal (bản điều khiển, mới nhất), gồm 3 file:
index.php: giao diện nhiều tab (Tổng quan, Dịch vụ, Site, Database, PHP & Node, Log, Hệ thống). Làm được: start/stop/restart/reload dịch vụ, nginx -t; tạo site (Laravel/PHP trống/git clone, tự tạo DB và sửa .env), xóa site vào thùng rác, sửa quyền; tạo/xóa/sao lưu database; cài PHP, đặt mặc định, sửa php.ini, bật/tắt extension, đổi PHP theo từng site; cài Node qua fnm; xem log; apt update/upgrade. Chỉ truy cập từ localhost, kiểm tra Host chống DNS rebinding, thao tác ghi cần token chống CSRF.
devctl: script đặc quyền (root), chỉ nhận danh sách lệnh cố định, kiểm tra chặt tham số, tự chạy lại trong unit systemd-run sạch (để sống sót khi restart php-fpm). Cache cấu hình PHP-per-site ở /etc/devportal/php-map.entries và sinh /etc/nginx/conf.d/00-devportal-map.conf.
install.sh: tạo /etc/devportal.conf, cài devctl (root-owned), tạo /etc/sudoers.d/devportal (NOPASSWD chỉ cho /usr/local/bin/devctl), chuyển khối map $site $php_sock cũ sang file do devctl quản lý (có backup .bak-devportal), tạo portal.conf cho portal.test.
Cài đặt: đặt 3 file cùng thư mục, chạy sudo bash install.sh, thêm 127.0.0.1 portal.test vào hosts Windows, mở https://portal.test.
Điểm cần lưu ý / việc còn dở
Chưa chạy thử trên máy thật: devctl, sudo, systemd-run, sinh map nginx. Nếu lỗi, kiểm tra systemctl show php8.3-fpm -p NoNewPrivileges -p ProtectSystem (nếu NoNewPrivileges=yes thì sudo từ portal bị chặn).
Đánh đổi bảo mật: mọi code chạy bằng user của bạn (kể cả các dự án Laravel) có thể gọi sudo devctl; phạm vi bị giới hạn ở danh sách lệnh trắng (dịch vụ, PHP, apt, chown trong thư mục site).
Mật khẩu MySQL dev/dev nằm trong hằng số đầu index.php.
Sau install.sh, khối map cũ trong dev-sites.conf bị gỡ; nếu nginx báo trùng biến $php_sock, kiểm tra các file conf.d.
Ý tưởng có thể bổ sung: theo dõi queue worker, dung lượng ext4.vhdx, Cockpit cho terminal/log hệ thống, setup.sh dựng lại toàn bộ môi trường trong repo dotfiles.
Dashboard giám sát (giai đoạn 0–2, 2026-12-06)
Cấu trúc: index.php (router + HTML), lib/{bootstrap,probes,actions,store}.php, assets/{app.css, js/core.js, js/app.js, js/dashboard.js, vendor/uPlot}, collector.php, systemd/devportal-collector.{service,timer}, tests/smoke.sh. Kế hoạch: PLAN-dashboard.md.
Collector: chạy mỗi phút (systemd timer, User=doanquangnd), ghi ~/.devportal/metrics.sqlite (thô 48h, gộp 5 phút 30 ngày). Chạy thử: php collector.php -v. Cài timer: sudo bash install.sh (chạy lại được nhiều lần).
API lịch sử: ?part=history&m=cpu.pct,svc.mem.*&range=1h|6h|24h|7d|30d.
Kiểm tra sau khi sửa code: bash tests/smoke.sh.
Giai đoạn 3 (giám sát site): lib/sitemon.php. Collector đọc tăng dần /var/log/nginx/devportal.log (log riêng có $host, do nginx/01-devportal-log.conf tạo, bỏ qua request của portal và health check), health check HTTPS từng site mỗi HEALTH_EVERY phút (User-Agent DevPortal-Health), đếm dòng ERROR mới trong storage/logs, failed_jobs (5 phút/lần), worker artisan (queue/horizon/schedule… quét /proc). API ?part=sitestats. Unit test: php tests/unit.php.
Giai đoạn 4 (cảnh báo): lib/alerts.php, assets/js/alerts.js. 12 luật (ALERT_DEFAULTS), chống nhấp nháy (xấu "for" lượt mới mở, tốt 2 lượt mới đóng), bảng alert trong metrics.sqlite (giữ 30 ngày). Dịch vụ đã disable thì không báo. Ghi đè ngưỡng/bật tắt trong ~/.devportal/settings.json → "alerts": {"mem_high": {"pct": 85}}. Thông báo Windows (toast qua powershell.exe) mặc định tắt, bật bằng ô "thông báo Windows" trên thẻ Cảnh báo. API ?part=alerts, act alert-ack / toast / toast-test.
Giai đoạn 5 (cài đặt, hoàn thiện): tab Cài đặt (assets/js/settings.js) sửa ngưỡng/bật tắt 12 luật cảnh báo, health check mỗi N phút, thời gian giữ dữ liệu, đường dẫn VHDX, thông báo Windows; lưu ~/.devportal/settings.json (SETTINGS_SCHEMA trong lib/bootstrap.php kiểm tra giới hạn; "Khôi phục mặc định" đổi tên file thành .bak). Màu Sáng/Tối/Theo hệ thống và chu kỳ tự làm mới lưu trong localStorage của trình duyệt. Nút "Dọn và nén" xóa số liệu không còn dùng và VACUUM SQLite. Giao diện co lại cho màn hình ≤ 640px.
Sidebar + Nginx + Dự án (2026-12-06): menu dọc bên trái (thu gọn thành nút ☰ khi màn hình ≤ 900px). Tab "Dự án & site" quét ~/workspace/projects (đổi trong Cài đặt → projects_dir), nhận diện Laravel/WordPress/Vue/React/Next/Nuxt/PHP/tĩnh/Go/Python/monorepo, ghép domain từ nginx (cả wildcard $site), dev server đang chạy (ss -ltnp, theo cwd tiến trình); nút "Tạo domain" sinh file nginx theo loại. Tab Nginx: đọc conf.d + sites-available (không cần root), sửa/kiểm tra/lưu/bật tắt/xóa/khôi phục qua `devctl nginx-conf` (stdin), luôn: nginx-validate.pl chặn directive nguy hiểm → sao lưu /var/lib/devportal/nginx-backup (20 bản/file) → nginx -t → lỗi thì hoàn tác. Thùng rác: /var/lib/devportal/nginx-trash. File 00-devportal-map.conf, 01-devportal-log.conf chỉ xem.
Đánh đổi bảo mật: quyền sửa cấu hình nginx gần với root (master nginx chạy root). Bộ kiểm tra chặn đường ghi file đã biết (log ngoài /var/log/nginx, *_temp_path, *_cache_path, include ngoài /etc/nginx, load_module, module script) nhưng là danh sách chặn, không phải bảo đảm tuyệt đối.
