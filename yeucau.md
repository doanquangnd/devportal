# Kế hoạch giảm RAM và dung lượng ổ WSL2

Dec 6, 2026 · @Tran Doan Quang

## Tóm tắt

RAM 6–8GB chủ yếu là **page cache của Linux** mà WSL chưa trả lại cho Windows, cộng thêm vài service cấu hình mặc định quá rộng. Con số 150GB trên Windows là **file ext4.vhdx chỉ phình mà không tự co**, có thể cộng thêm VHDX cũ của Docker Desktop.

| Hiện tượng | Nguyên nhân chính | Cách xử lý |
| --- | --- | --- |
| VmmemWSL 6–8GB | Linux dùng RAM trống làm cache file; `autoMemoryReclaim=gradual` trả về chậm; `memory=8GB` nên cache lấp đầy tới gần 8GB | Đổi sang `dropCache`, hạ trần xuống 6GB, siết MySQL/PHP-FPM/Redis, tắt service thừa |
| ext4.vhdx 150GB, dữ liệu thật 29GB | VHDX chỉ lớn lên; file đã xóa vẫn chiếm chỗ đến khi compact hoặc trim trên disk sparse | Dọn trong WSL → `fstrim` → compact hoặc bật sparse |
| Dung lượng khác còn lại | VHDX Docker Desktop cũ, swap.vhdx, binlog MySQL, cache npm/composer | Tìm và xóa sau khi kiểm tra |

Thứ tự làm: (1) chẩn đoán để có số liệu gốc, (2) sửa RAM, (3) dọn và co ổ đĩa, (4) theo dõi định kỳ. Mỗi lệnh được đánh dấu **\[Windows PowerShell\]** hoặc **\[WSL\]**. Lệnh xóa không hoàn tác được ghi rõ là cần kiểm tra trước khi chạy.

## Bước 1: Chẩn đoán (chỉ đọc, không thay đổi gì)

Chạy các lệnh dưới và lưu kết quả lại để so sánh sau khi tối ưu.

**\[Windows PowerShell\]** Phiên bản WSL, các distro đang đăng ký và đường dẫn VHDX của từng distro:

```powershell
wsl --version
wsl -l -v
Get-ChildItem HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss | ForEach-Object {
  $p = Get-ItemProperty $_.PSPath
  [pscustomobject]@{ Name = $p.DistributionName; Path = $p.BasePath }
}
```

**\[Windows PowerShell\]** Tìm mọi file VHDX (Ubuntu, Docker cũ, swap) và kích thước:

```powershell
$dirs = "$env:LOCALAPPDATA\Packages", "$env:LOCALAPPDATA\Docker", "$env:LOCALAPPDATA\wsl", "$env:TEMP", "C:\ProgramData\DockerDesktop"
Get-ChildItem $dirs -Recurse -Filter *.vhdx -ErrorAction SilentlyContinue |
  Select-Object FullName, @{n='GB'; e={[math]::Round($_.Length/1GB,1)}} |
  Sort-Object GB -Descending | Format-Table -AutoSize
```

Với file đã bật sparse, cột GB ở trên là kích thước logic. Dung lượng thật nằm ở Explorer → chuột phải file → Properties → **Size on disk**. Kiểm tra file có đang sparse không: `fsutil sparse queryflag "<đường dẫn ext4.vhdx>"`.

**\[Windows PowerShell\]** RAM mà WSL đang giữ (mở PowerShell bằng Administrator):

```powershell
Get-Process vmmem* -ErrorAction SilentlyContinue | Select-Object Name, @{n='MB'; e={[math]::Round($_.WorkingSet64/1MB)}}
Get-Content "$env:USERPROFILE\.wslconfig"
```

**\[WSL\]** RAM bên trong: phần `buff/cache` lớn là dấu hiệu cache chưa được trả về.

```bash
free -h
ps -eo pid,user,rss,comm --sort=-rss | head -20 | awk 'NR==1{print;next}{printf "%-8s %-12s %7.0f MB  %s\n",$1,$2,$3/1024,$4}'
systemd-cgtop -m --iterations=1 | head -25
systemctl list-units --type=service --state=running --no-pager
```

**\[WSL\]** Dung lượng bên trong distro:

```bash
df -h /
sudo du -xh --max-depth=1 / 2>/dev/null | sort -h | tail -15
sudo du -sh /var/lib/mysql /var/lib/docker /var/lib/containerd /var/log /var/cache/apt /var/lib/snapd 2>/dev/null
du -sh ~/.cache ~/.npm ~/.local/share/pnpm ~/.cache/composer ~/.config/composer ~/.vscode-server ~/.local/share/fnm 2>/dev/null
sudo ls -lh /var/lib/mysql | grep -E 'binlog|ibdata|undo'
sudo apt install -y ncdu && sudo ncdu -x /
```

`ncdu` cho phép duyệt thư mục nào lớn nhất bằng phím mũi tên, nhấn `q` để thoát. Nên xem kỹ `~/workspace` (nhiều `node_modules`, `vendor`, `storage/logs`).

## Bước 2: Giảm RAM

Mục tiêu: WSL dùng khoảng 2–3GB khi chỉ chạy nginx, PHP-FPM, MySQL, Redis và VS Code, và trả cache về cho Windows trong vài phút.

### 2.1 Sửa .wslconfig

**\[Windows\]** Mở `%USERPROFILE%\.wslconfig` (ví dụ `notepad $env:USERPROFILE\.wslconfig`) và thay bằng nội dung dưới. Thay đổi so với hiện tại: `memory` 8GB → 6GB, `autoMemoryReclaim` gradual → dropCache, thêm `sparseVhd=true` và `autoProxy=true`.

```ini
[wsl2]
memory=6GB
processors=8
swap=2GB
networkingMode=mirrored
dnsTunneling=true
firewall=true
autoProxy=true
guiApplications=false
vmIdleTimeout=-1

[experimental]
autoMemoryReclaim=dropCache
sparseVhd=true
```

- `dropCache` xả cache ngay khi WSL rảnh CPU, còn `gradual` trả về rất chậm. Đổi lại, lần đọc file đầu tiên sau khi xả sẽ chậm hơn một chút.
- `sparseVhd=true` chỉ áp dụng cho VHD **tạo mới**. Distro Ubuntu hiện tại phải bật riêng ở bước 3.
- Nếu `composer install` hay `pnpm build` bị kill vì thiếu RAM, nâng `memory` lên 7GB hoặc 8GB.

**\[Windows PowerShell\]** Áp dụng: `wsl --shutdown`, đợi khoảng 10 giây rồi mở lại Ubuntu.

### 2.2 Tắt service thừa

**\[WSL\]** Xem danh sách service đang chạy ở bước 1, rồi tắt những gì không dùng. Các ứng viên thường gặp:

```bash
sudo systemctl disable --now dnsmasq            # đã bỏ dùng
sudo systemctl disable --now apache2 2>/dev/null # hay bị kéo vào khi cài php
sudo systemctl disable --now snapd snapd.socket 2>/dev/null
sudo systemctl disable --now multipathd 2>/dev/null
ls /etc/php/                                     # PHP nào đã cài
systemctl list-units 'php*-fpm*' --no-pager      # PHP-FPM nào đang chạy
```

Mỗi bản PHP-FPM chạy song song tốn thêm 50–150MB. Chỉ giữ bản mặc định (8.3) và bản nào site thật sự dùng, ví dụ `sudo systemctl disable --now php8.1-fpm`. Dev Portal vẫn bật lại được khi cần.

### 2.3 MySQL

**\[WSL\]** Tạo file cấu hình riêng để không đụng vào file gốc:

```bash
sudo tee /etc/mysql/mysql.conf.d/zz-dev-lowmem.cnf >/dev/null <<'EOF'
[mysqld]
innodb_buffer_pool_size = 256M
innodb_log_buffer_size  = 8M
performance_schema      = OFF
max_connections         = 50
table_open_cache        = 400
tmp_table_size          = 32M
max_heap_table_size     = 32M
# binlog không cần cho dev, lại tốn nhiều GB ổ đĩa theo thời gian
disable_log_bin
EOF
sudo systemctl restart mysql
mysql -u dev -p -e "SELECT @@innodb_buffer_pool_size/1024/1024 AS pool_mb, @@performance_schema, @@log_bin;"
```

Tắt `performance_schema` thường tiết kiệm 150–400MB. Nếu một database dev rất lớn và truy vấn chậm, tăng buffer pool lên 512M.

### 2.4 PHP-FPM

**\[WSL\]** Chuyển pool sang `ondemand` để worker chỉ sinh ra khi có request và tự thoát khi rảnh:

```bash
F=/etc/php/8.3/fpm/pool.d/www.conf
sudo cp $F $F.bak
sudo sed -i -E 's/^pm = .*/pm = ondemand/; s/^;?pm.max_children = .*/pm.max_children = 6/; s/^;?pm.process_idle_timeout = .*/pm.process_idle_timeout = 20s/; s/^;?pm.max_requests = .*/pm.max_requests = 500/' $F
grep -E '^pm' $F
sudo php-fpm8.3 -t && sudo systemctl restart php8.3-fpm
```

Lặp lại cho từng bản PHP-FPM còn bật. File `www.conf` vẫn giữ `user`/`group`/`listen.owner` là doanquangnd như đã sửa trước đây.

### 2.5 Redis

**\[WSL\]** Đặt trần bộ nhớ và tắt snapshot RDB (dữ liệu cache dev không cần lưu xuống ổ):

```bash
sudo sed -i -E 's/^#? ?maxmemory .*/maxmemory 256mb/; s/^#? ?maxmemory-policy .*/maxmemory-policy allkeys-lru/' /etc/redis/redis.conf
echo 'save ""' | sudo tee -a /etc/redis/redis.conf
sudo systemctl restart redis-server
redis-cli info memory | grep -E 'used_memory_human|maxmemory_human'
```

Nếu dùng Redis cho queue Laravel và muốn giữ job qua lần khởi động lại, bỏ dòng `save ""`.

### 2.6 Node, VS Code, journald

- **VS Code Remote** thường là tiến trình ăn RAM nhất (`node` của `~/.vscode-server`, Intelephense, ESLint, TS server). Tắt extension không dùng cho workspace WSL, đóng cửa sổ VS Code không còn làm.
- **Watcher bị bỏ quên**: `pgrep -af 'vite|webpack|tsc|npm run|artisan (queue|horizon)'` rồi `kill` tiến trình không cần.
- **journald**: giới hạn log hệ thống ở 200MB.

```bash
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' | sudo tee /etc/systemd/journald.conf.d/size.conf
sudo systemctl restart systemd-journald
```

## Bước 3: Dọn và co ổ đĩa

Mục tiêu: file ext4.vhdx trên Windows xuống gần mức dữ liệu thật (khoảng 25–30GB) và không còn VHDX Docker bỏ quên. Làm theo đúng thứ tự: dọn bên trong trước, rồi mới co file.

### 3.0 Sao lưu trước khi co (khuyên làm)

**\[Windows PowerShell\]** Thay `Ubuntu` bằng tên distro thấy ở `wsl -l -v`. File tar khoảng bằng dữ liệu thật (\~29GB), nên lưu ra ổ khác nếu có.

```powershell
wsl --shutdown
wsl --export Ubuntu D:\wsl-backup\ubuntu-2026-12-06.tar
```

### 3.1 Dọn bên trong WSL

**\[WSL\]** Các lệnh dưới chỉ xóa cache, tải lại được khi cần:

```bash
sudo apt autoremove --purge -y && sudo apt clean
sudo journalctl --vacuum-size=100M
npm cache clean --force 2>/dev/null
pnpm store prune 2>/dev/null
composer clear-cache 2>/dev/null
rm -rf ~/.cache/pip ~/.cache/yarn ~/.cache/node-gyp 2>/dev/null
find ~/workspace -path '*/storage/logs/*.log' -size +50M -exec ls -lh {} \;
```

Lệnh cuối chỉ liệt kê log Laravel trên 50MB; xem xong, xóa bằng tay những file không cần.

**\[WSL\]** Binlog MySQL cũ (sau khi đã thêm `disable_log_bin` ở bước 2.3). Kiểm tra trước, chỉ xóa khi `@@log_bin` trả về 0:

```bash
mysql -u dev -p -e 'SELECT @@log_bin;'
sudo ls -lh /var/lib/mysql/binlog.* 2>/dev/null
sudo systemctl stop mysql
sudo rm -f /var/lib/mysql/binlog.[0-9]* /var/lib/mysql/binlog.index
sudo systemctl start mysql
```

**\[WSL\]** Tàn dư Docker Engine (nếu từng cài `docker-ce` trong Ubuntu). Đây là thao tác **không hoàn tác**, xóa toàn bộ image và volume cũ, nên xem dung lượng và chắc chắn không còn cần trước khi chạy dòng `rm`:

```bash
sudo du -sh /var/lib/docker /var/lib/containerd 2>/dev/null
# chỉ chạy khi chắc chắn:
sudo rm -rf /var/lib/docker /var/lib/containerd
```

**\[WSL\]** `node_modules` của dự án cũ: `npx npkill -d ~/workspace` liệt kê và cho chọn xóa từng thư mục.

**\[WSL\]** Cuối cùng, báo cho ổ ảo biết các khối đã trống (bắt buộc trước khi co):

```bash
sudo fstrim -av
```

### 3.2 Xóa VHDX Docker Desktop cũ

**\[Windows PowerShell\]** Nếu `wsl -l -v` còn `docker-desktop` hoặc `docker-desktop-data`, gỡ đăng ký. Lệnh này **xóa luôn VHDX** của distro đó và không hoàn tác được:

```powershell
wsl -l -v
wsl --unregister docker-desktop
wsl --unregister docker-desktop-data
```

Sau đó kiểm tra các thư mục còn sót và xóa bằng Explorer nếu còn: `%LOCALAPPDATA%\Docker` (chứa `wsl\disk\docker_data.vhdx` hoặc `wsl\data\ext4.vhdx`), `%APPDATA%\Docker`, `%APPDATA%\Docker Desktop`, `C:\ProgramData\DockerDesktop`, `%USERPROFILE%\.docker`. File `swap.vhdx` trong `%TEMP%` là của WSL hiện tại, để nguyên.

### 3.3 Co ext4.vhdx của Ubuntu

Cách B co ngay và chắc chắn nhất; cách A để file tự co dần về sau; cách C là phương án cuối. Nên làm B một lần, rồi cân nhắc A.

**Cách B – compact thủ công (làm trước).** Disk sparse không compact được, nên tắt sparse tạm thời. Mở **PowerShell bằng Administrator**:

```powershell
wsl --shutdown
wsl --manage Ubuntu --set-sparse false
$vhd = "<đường dẫn ext4.vhdx từ bước 1>"

# Windows Pro/Enterprise có Hyper-V:
Optimize-VHD -Path $vhd -Mode Full

# Windows Home (không có Optimize-VHD): dùng diskpart
@"
select vdisk file="$vhd"
attach vdisk readonly
compact vdisk
detach vdisk
exit
"@ | Set-Content "$env:TEMP\compact.txt" -Encoding ascii
diskpart /s "$env:TEMP\compact.txt"

Get-Item $vhd | Select-Object @{n='GB'; e={[math]::Round($_.Length/1GB,1)}}
```

**Cách A – bật sparse để tự co về sau.** Disk sparse trả lại chỗ trống cho Windows mỗi khi `fstrim` chạy trong WSL:

```powershell
wsl --shutdown
wsl --manage Ubuntu --set-sparse true
```

Từ WSL 2.5 đến 3.0.1, lệnh này bị chặn với thông báo "Sparse VHD support is currently disabled due to potential data corruption". Khi đó phải thêm `--allow-unsafe`, nghĩa là chấp nhận rủi ro hỏng dữ liệu đã được Microsoft cảnh báo. Bản 3.0.2 (đang pre-release) bỏ yêu cầu này nhưng vẫn ghi là thử nghiệm. Vì vậy, chỉ bật sparse khi đã có bản sao lưu ở 3.0; nếu không muốn rủi ro, bỏ qua cách A và lặp lại cách B mỗi vài tháng.

**Cách C – làm mới hoàn toàn (nếu A và B không đủ).** Nhập lại từ bản export ở 3.0 tạo ra VHDX mới gọn nhất. Lệnh `--unregister` xóa distro hiện tại, chỉ chạy khi file tar đã có và đọc được:

```powershell
wsl --unregister Ubuntu
wsl --import Ubuntu "$env:LOCALAPPDATA\wsl\Ubuntu" D:\wsl-backup\ubuntu-2026-12-06.tar
```

Sau khi import, `/etc/wsl.conf` đã có `[user] default=doanquangnd` nên vẫn đăng nhập đúng user.

## Bước 4: Kiểm tra kết quả và theo dõi định kỳ

Sau khi làm xong bước 2 và 3, chạy lại các lệnh ở bước 1 và so với số gốc.

| Chỉ số | Cách đo | Mục tiêu |
| --- | --- | --- |
| RAM WSL khi rảnh | VmmemWSL trong Task Manager, 5 phút sau khi không build | dưới 3GB |
| RAM bên trong | `free -h`, cột used | dưới 2,5GB |
| ext4.vhdx | Size on disk trong Explorer | gần bằng `df -h /` cộng 2–5GB |
| VHDX Docker | Lệnh tìm VHDX ở bước 1 | không còn |

**\[WSL\]** Để không phình lại, bật trim tự động hàng tuần (Ubuntu có sẵn timer này):

```bash
sudo systemctl enable --now fstrim.timer
systemctl list-timers fstrim.timer --no-pager
```

Nếu không bật sparse (cách A), lặp lại 3.1 và cách B khoảng 3 tháng một lần, hoặc khi Size on disk vượt dữ liệu thật hơn 20GB. Ý tưởng đã ghi trong ghi chú Dev Portal (hiển thị dung lượng ext4.vhdx) sẽ giúp thấy sớm khi file phình.

## Nguồn

- [Advanced settings configuration in WSL (Microsoft Learn)](https://learn.microsoft.com/windows/wsl/wsl-config): `memory`, `swap`, `vmIdleTimeout`, `autoMemoryReclaim` (disabled / gradual / dropCache), `sparseVhd` chỉ áp dụng cho VHD mới
- [Sparse VHD không tự co, Optimize-VHD báo lỗi với disk sparse (Microsoft Q&A)](https://learn.microsoft.com/en-us/answers/a/1444303)
- [microsoft/WSL issue 13075](https://github.com/microsoft/WSL/issues/13075): thông báo chặn sparse và cờ `--allow-unsafe`
- [WSL 3.0.2 pre-release và sparse VHD (XenoSpectrum)](https://xenospectrum.com/en/wsl302-vnuma-sparse-vhd-scope/)
- [Managing WSL disk space (DEV Community)](https://dev.to/octasoft-ltd/managing-wsl-disk-space-fm9): thứ tự fstrim → shutdown → Optimize-VHD hoặc diskpart
