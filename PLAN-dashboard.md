# Kế hoạch: nâng cấp Dev Portal thành dashboard giám sát hoàn chỉnh

Ngày 2026-12-06

## 1. Hiện trạng (đã kiểm tra trên máy)

- `index.php` có 1554 dòng, gồm cả API PHP, HTML, CSS và JS trong một file. Giao diện có 7 tab: Tổng quan, Dịch vụ, Site, Database, PHP & Node, Log, Hệ thống.
- Portal đang chạy ở https://portal.test (trả về 200). `?part=live` phản hồi trong khoảng 80ms. `devctl` đã cài và giống hệt bản trong thư mục.
- Chỉ có **số liệu tức thời**: trình duyệt hỏi lại mỗi 5 giây, không lưu lịch sử, không có biểu đồ, không có cảnh báo. Đóng tab là mất số liệu.
- Thư mục chưa phải git repo.
- Điều kiện thuận lợi đã kiểm tra:
  - PHP có sẵn `pdo_sqlite`.
  - User `doanquangnd` thuộc nhóm `adm`, nên đọc được `/var/log/nginx/*.log` mà không cần devctl.
  - `systemd --user` đang chạy.
  - Đọc được `/mnt/c/WSL/Ubuntu/ext4.vhdx`, hiện 25GB.
- Redis đang tắt, MySQL đã siết (`max_conn=50`). Có 2 site: `shofy`, `quiz-app`.

## 2. Mục tiêu

1. **Lịch sử và biểu đồ**: CPU, RAM, swap, ổ đĩa trong WSL, kích thước ext4.vhdx, RAM theo từng dịch vụ, MySQL (kết nối, truy vấn/giây), nginx (request/phút, tỷ lệ 5xx). Xem được 1 giờ, 24 giờ và 7 ngày.
2. **Cảnh báo**:
   - Dịch vụ chết.
   - RAM hoặc swap vượt ngưỡng.
   - VHDX phình: kích thước VHDX trừ `df` vượt 20GB, tức đến lúc cần compact.
   - Ổ đầy.
   - Nhiều lỗi 5xx.
   - Site trả lỗi.
   - Laravel ghi log ERROR.
3. **Giám sát mới**:
   - CPU% (tính từ `/proc/stat`).
   - Kích thước VHDX.
   - Health check từng site: mã HTTP và thời gian phản hồi.
   - Queue worker, Horizon, schedule.
   - `failed_jobs` của từng site.
   - Hạn của chứng chỉ mkcert.
4. **Giao diện**: trang Tổng quan gồm hàng KPI (ô số kèm sparkline), lưới biểu đồ và danh sách cảnh báo đang mở. Có dark/light theo hệ thống.

Ngoài phạm vi: điều khiển từ xa qua LAN, đa người dùng, gửi thông báo ra ngoài (email/Telegram).

## 3. Kiến trúc đề xuất

```
devportal/
├── index.php            # chỉ còn: kiểm tra host/CSRF, router ?part= / ?act=, trả HTML khung
├── lib/
│   ├── bootstrap.php    # cấu hình, PATH, hàm tiện ích (sh, out, fail, token…)
│   ├── probes.php       # đo số liệu: system, cpu, services, mysql, redis, nginx, vhdx, sites…
│   ├── actions.php      # handleAct (giữ nguyên logic hiện có)
│   ├── store.php        # SQLite: ghi mẫu, gộp, truy vấn lịch sử, dọn dữ liệu cũ
│   └── alerts.php       # luật ngưỡng → sự kiện mở/đóng
├── collector.php        # CLI, chạy mỗi phút bằng systemd --user timer
├── assets/
│   ├── app.css
│   ├── app.js           # vanilla JS, chia module theo tab
│   └── uplot.min.js     # thư viện biểu đồ ~45KB, lưu tại chỗ (không dùng CDN)
├── systemd/devportal-collector.{service,timer}
├── devctl, install.sh   # install.sh thêm bước cài timer
└── tests/smoke.sh       # php -l + gọi từng ?part= và kiểm tra JSON
```

**Các quyết định chính:**

- **Collector chạy nền thay vì để trình duyệt hỏi**: lịch sử được ghi cả khi không mở portal. Chạy bằng `systemd --user` dưới user thường, nên không cần thêm quyền root. Mỗi lần chạy tốn chưa tới 1 giây CPU mỗi phút.
- **Lưu bằng SQLite** ở `~/.devportal/metrics.sqlite`, không dùng MySQL. Lý do: dashboard vẫn chạy khi MySQL chết, mà đó lại chính là lúc cần xem nhất.
  - Khoảng xem: 1h và 6h đọc mẫu thô (bước 1 phút); 24h đọc bảng gộp (bước 5 phút); 7d bước 15 phút; 30d bước 1 giờ.
  - Bảng `samples(ts, metric, value)` lưu dữ liệu thô mỗi phút trong 48 giờ.
  - Bảng `rollup_5m` giữ 30 ngày.
  - Ước tính dưới 20MB.
- **Dùng chung code đo**: `probes.php` được cả web (số liệu tức thời) và collector (ghi lịch sử) gọi, không viết hai lần.
- **Không thêm bước build**: không npm, không framework, dễ sửa trực tiếp như hiện nay. uPlot là một file JS, nhẹ và nhanh với chuỗi thời gian.
- **Số liệu VHDX**: lấy kích thước logic bằng `stat` qua `/mnt/c` (nhanh). "Size on disk" chỉ cần khi bật sparse, phải gọi `powershell.exe` nên chậm (khoảng 1–2 giây), vì vậy chỉ đo mỗi giờ.
- **nginx**: đọc tăng dần `access.log` (nhớ vị trí byte đã đọc, xử lý cả khi logrotate), đếm request và 5xx theo từng `server_name`. Cần định dạng log có `$host`; nếu định dạng hiện tại chưa có thì thêm `log_format` qua devctl.
- **Bảo mật giữ nguyên**: chỉ cho localhost, kiểm tra Host, CSRF token. API mới chỉ đọc, không mở thêm lệnh root nào.

### 3.1 Chốt công nghệ (đã phân tích, có đo trên máy)

| Thành phần | Chọn | Loại bỏ | Lý do |
|---|---|---|---|
| Nền tảng | **Tự xây, giữ PHP + devctl** | Netdata, Prometheus+Grafana, Beszel | Netdata ~150MB RAM, Prom+Grafana ~300MB+, đều trùng chức năng và không điều khiển được site/PHP/DB |
| Backend | **PHP 8.3 thuần** | Go, Node daemon | Đã có PHP-FPM sẵn, nên chạy thêm không tốn RAM; giữ được mô hình bảo mật devctl |
| Collector | **PHP CLI + systemd --user timer 60s** | Daemon chạy thường trực | Đo được: 0.1s, 34MB mỗi lần chạy rồi thoát, khi nghỉ không chiếm RAM |
| Lưu trữ | **SQLite WAL, bảng WITHOUT ROWID PK(metric, ts)** | MySQL, RRDtool, Prometheus TSDB | Đo được: ghi 115k mẫu (48h × 40 số liệu) mất 0.21s, truy vấn 24h mất 0.8ms; vẫn xem được khi MySQL chết |
| Cập nhật trực tiếp | **Polling 5s, dừng khi tab ẩn** | SSE, WebSocket | `pm.max_children=5`: mỗi kết nối SSE giữ chặt 1 worker PHP-FPM; WebSocket phải thêm daemon |
| Frontend | **Vanilla JS, ES modules gốc, mỗi tab một file** | Vue/React + Vite, Alpine | Code hiện tại đã là vanilla; không cần bước build; chỉ một người dùng nên không cần framework |
| Biểu đồ | **uPlot (~50KB, lưu tại chỗ)** | Chart.js (~200KB), ECharts (~1MB), tự vẽ SVG | Nhỏ và nhanh nhất cho chuỗi thời gian, có sẵn zoom và tooltip |

## 4. Các giai đoạn

Mỗi giai đoạn khi xong đều phải dùng được và kiểm tra được.

| # | Việc | Kết quả kiểm tra |
|---|---|---|
| **0** ✅ | `git init` và commit bản hiện tại làm mốc. Tách `index.php` thành `lib/` và `assets/`, **không đổi hành vi**, API `?part=`/`?act=` giữ nguyên. Viết `tests/smoke.sh`. | Smoke test qua, 7 tab hoạt động như cũ |
| **1** ✅ | `store.php` + `collector.php` + systemd timer: CPU%, RAM, swap, disk, load, RAM từng dịch vụ, MySQL, Redis, VHDX. API `?part=history&m=…&range=1h\|24h\|7d`. | `systemctl --user list-timers` thấy timer; sau 10 phút có khoảng 10 mẫu cho mỗi số liệu |
| **2** ✅ | Trang Tổng quan mới: hàng KPI có sparkline, biểu đồ CPU/RAM, RAM từng dịch vụ (stacked), ổ đĩa + VHDX, chọn khoảng 1h/24h/7d. | Mở portal thấy biểu đồ có dữ liệu thật |
| **3** ✅ | Giám sát mới: nginx req/5xx theo site, health check site, queue worker/Horizon/schedule, `failed_jobs`, số dòng ERROR trong log Laravel, hạn chứng chỉ mkcert. | Mỗi site trên tab Site có cột trạng thái và độ trễ |
| **4** ✅ | Cảnh báo: luật ngưỡng ghi trong cấu hình, collector mở/đóng sự kiện (có chống nhấp nháy: phải vượt N lần liên tiếp), banner trên giao diện, lịch sử sự kiện. Tùy chọn: thông báo toast trên Windows qua `powershell.exe`. | Dừng MySQL thì trong vòng 1–2 phút có cảnh báo; bật lại thì cảnh báo tự đóng |
| **5** ✅ | Hoàn thiện: trang Cài đặt (ngưỡng, thời gian giữ dữ liệu), dark mode, giao diện vừa màn hình nhỏ, cập nhật `install.sh` và `Instructions.md`. | Cài lại sạch bằng `sudo bash install.sh` chạy được |

Thứ tự nên làm 0 → 1 → 2 trước vì đó là phần cốt lõi. 3, 4 và 5 có thể đổi thứ tự.

## 5. Rủi ro và cách xử lý

- **Refactor làm hỏng chức năng đang chạy**: có commit mốc ở giai đoạn 0, smoke test, giữ nguyên API.
- **Collector bị treo vì lệnh chậm** (`powershell.exe`, MySQL không phản hồi): mỗi phép đo có timeout riêng; một phép đo lỗi chỉ ghi null, không làm hỏng cả lần chạy.
- **SQLite bị khóa khi web đọc đúng lúc collector ghi**: bật chế độ WAL và `busy_timeout`.
- **WSL tắt nên lịch sử bị trống**: biểu đồ hiện khoảng trống, không nối liền qua quãng thiếu dữ liệu.
- **Logrotate của nginx**: lưu inode cùng vị trí byte đã đọc; nếu inode đổi thì đọc lại từ đầu file mới.

## 6. Câu hỏi cần chốt

1. Thư viện biểu đồ: **uPlot lưu tại chỗ** (đề xuất) hay tự vẽ SVG (không phụ thuộc gì nhưng tốn công hơn)?
2. Chu kỳ collector: **60 giây** (đề xuất) hay 30 giây?
3. Có muốn thông báo toast trên Windows khi có cảnh báo không?
4. Phạm vi lần này: làm hết 0–5, hay chỉ 0–2 trước rồi xem lại?
