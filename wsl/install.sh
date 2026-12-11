#!/usr/bin/env bash
# Cài Dev Portal (bản điều khiển) trong WSL2 Ubuntu.
# Chạy:  sudo bash install.sh
# Cần có sẵn trong cùng thư mục: index.php, collector.php, devctl, lib/, assets/, systemd/
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Hãy chạy bằng sudo: sudo bash install.sh"; exit 1; }
DEV_USER=${SUDO_USER:-}
[ -n "$DEV_USER" ] && [ "$DEV_USER" != root ] || { echo "Chạy bằng 'sudo' từ user thường (không phải root thật)."; exit 1; }

HERE=$(cd "$(dirname "$0")" && pwd)
DEV_HOME=$(getent passwd "$DEV_USER" | cut -d: -f6)
SITES_DIR=${SITES_DIR:-$DEV_HOME/workspace/projects/laravel}
PORTAL_DIR=${PORTAL_DIR:-$HERE}   # mặc định: chạy ngay tại thư mục chứa install.sh (devportal/wsl)
CERT=$DEV_HOME/.certs/dev.pem
KEY=$DEV_HOME/.certs/dev-key.pem

for f in index.php collector.php du.php devctl nginx-validate.pl lib/bootstrap.php systemd/devportal-collector.timer nginx/01-devportal-log.conf; do
  [ -f "$HERE/$f" ] || { echo "Thiếu $f cạnh install.sh"; exit 1; }
done
command -v nginx >/dev/null || { echo "Chưa cài nginx"; exit 1; }
command -v systemd-run >/dev/null || { echo "Không có systemd-run: bật systemd=true trong /etc/wsl.conf rồi wsl --shutdown"; exit 1; }

echo "▶ 1/7 Cấu hình /etc/devportal.conf"
cat >/etc/devportal.conf <<EOF
DEV_USER=$DEV_USER
DEV_HOME=$DEV_HOME
SITES_DIR=$SITES_DIR
EOF
chown root:root /etc/devportal.conf
chmod 644 /etc/devportal.conf

echo "▶ 2/7 Cài devctl (thuộc root, chỉ root ghi được)"
install -o root -g root -m 755 "$HERE/devctl" /usr/local/bin/devctl
install -d -o root -g root -m 755 /usr/local/lib/devportal
install -o root -g root -m 755 "$HERE/nginx-validate.pl" /usr/local/lib/devportal/nginx-validate.pl
install -d -o root -g root -m 755 /etc/devportal /var/lib/devportal/jobs

echo "▶ 3/7 Cho phép $DEV_USER chạy đúng một lệnh với sudo, không hỏi mật khẩu"
SUDOERS=/etc/sudoers.d/devportal
TMP=$(mktemp)
echo "$DEV_USER ALL=(root) NOPASSWD: /usr/local/bin/devctl" >"$TMP"
visudo -cf "$TMP" >/dev/null
install -o root -g root -m 440 "$TMP" "$SUDOERS"
rm -f "$TMP"

echo "▶ 4/7 Chuyển 'map \$site \$php_sock' sang file do devctl quản lý"
PHPVER=""
if [ -e /usr/bin/php ]; then
  PHPVER=$(basename "$(realpath /usr/bin/php)" | sed 's/^php//')
fi
[[ $PHPVER =~ ^[78]\.[0-9]$ ]] || PHPVER=8.3
[ -f /etc/devportal/php-map.entries ] || echo "default $PHPVER" >/etc/devportal/php-map.entries
chmod 644 /etc/devportal/php-map.entries

# Gỡ khối map cũ khỏi các file conf khác (có sao lưu), tránh khai báo trùng biến
for f in /etc/nginx/conf.d/*.conf; do
  [ -f "$f" ] || continue
  [ "$f" = /etc/nginx/conf.d/00-devportal-map.conf ] && continue
  if grep -qE '^[[:space:]]*map[[:space:]]+\$site[[:space:]]+\$php_sock' "$f"; then
    cp -p "$f" "$f.bak-devportal"
    awk '
      /^[[:space:]]*map[[:space:]]+\$site[[:space:]]+\$php_sock/ { skip=1 }
      skip { if ($0 ~ /^[[:space:]]*}/) { skip=0 } ; next }
      { print }
    ' "$f.bak-devportal" >"$f"
    echo "   đã gỡ khối map cũ trong $f (bản sao: $f.bak-devportal)"
  fi
done
DEVCTL_INNER=1 SUDO_USER="$DEV_USER" /usr/local/bin/devctl php-map default "$PHPVER" || {
  echo "!! nginx -t lỗi sau khi tạo map. Kiểm tra: sudo nginx -t"
  exit 1
}

echo "▶ 5/7 Cài portal vào $PORTAL_DIR"
install -d -o "$DEV_USER" -g "$DEV_USER" -m 755 "$PORTAL_DIR"
if [ "$(realpath "$HERE")" != "$(realpath "$PORTAL_DIR")" ]; then
  install -o "$DEV_USER" -g "$DEV_USER" -m 644 "$HERE/index.php" "$HERE/collector.php" "$HERE/du.php" "$PORTAL_DIR/"
  for d in lib assets; do
    cp -a "$HERE/$d" "$PORTAL_DIR/"
    chown -R "$DEV_USER:$DEV_USER" "$PORTAL_DIR/$d"
  done
else
  echo "   portal chạy ngay tại $PORTAL_DIR, không cần sao chép"
fi
install -d -o "$DEV_USER" -g "$DEV_USER" -m 700 "$DEV_HOME/.devportal" "$DEV_HOME/.devportal/jobs" "$DEV_HOME/.devportal/trash"

echo "▶ 6/7 Cài collector (systemd timer mỗi phút, chạy bằng $DEV_USER)"
for u in devportal-collector.service devportal-collector.timer; do
  sed -e "s|@USER@|$DEV_USER|g" -e "s|@DIR@|$PORTAL_DIR|g" "$HERE/systemd/$u" >"/etc/systemd/system/$u"
  chmod 644 "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --now devportal-collector.timer
systemctl list-timers devportal-collector.timer --no-pager 2>/dev/null | head -n 2 || true   # head đóng pipe sớm: bỏ qua SIGPIPE (pipefail)

echo "▶ 7/7 Cấu hình nginx cho portal.localhost và log cho collector"
# Trong WSL, cho *.localhost phân giải về 127.0.0.1 (giống trình duyệt): nss-myhostname của systemd
if ! getent hosts portal.localhost >/dev/null; then
  dpkg -s libnss-myhostname >/dev/null 2>&1 || apt-get install -y -qq libnss-myhostname >/dev/null || echo "   (không cài được libnss-myhostname)"
  if ! grep -qE '^hosts:.*\bmyhostname\b' /etc/nsswitch.conf; then
    cp -p /etc/nsswitch.conf /etc/nsswitch.conf.bak-devportal
    sed -i -E 's/^(hosts:[[:space:]]+files)/\1 myhostname/' /etc/nsswitch.conf
  fi
  getent hosts portal.localhost >/dev/null && echo "   *.localhost → 127.0.0.1 trong WSL: OK" || echo "   !! WSL vẫn chưa phân giải được *.localhost"
fi
CONFP=/etc/nginx/conf.d/portal.conf
if [ ! -f "$CONFP" ]; then
  if [ -f "$CERT" ] && [ -f "$KEY" ]; then
    SSL_LINES="    listen 443 ssl;
    ssl_certificate     $CERT;
    ssl_certificate_key $KEY;"
  else
    echo "   (chưa thấy chứng chỉ mkcert ở $CERT, chỉ bật HTTP)"
    SSL_LINES=""
  fi
  cat >"$CONFP" <<EOF
server {
    listen 80;
$SSL_LINES
    server_name portal.localhost;

    root $PORTAL_DIR;
    index index.php;

    # Chỉ cho phép từ chính máy này
    allow 127.0.0.1;
    allow ::1;
    deny all;

    location / { try_files \$uri /index.php?\$query_string; }
    location ~ \.php\$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:/run/php/php-fpm.sock;
        fastcgi_read_timeout 120s;
    }
}
EOF
fi
# Log riêng có tên host để đếm request/5xx theo site (file nằm trong /var/log/nginx nên logrotate đã lo)
CONFL=/etc/nginx/conf.d/01-devportal-log.conf
if ! cmp -s "$HERE/nginx/01-devportal-log.conf" "$CONFL"; then
  [ -f "$CONFL" ] && cp -p "$CONFL" "$CONFL.bak"
  install -m 644 "$HERE/nginx/01-devportal-log.conf" "$CONFL"
fi
if ! nginx -t; then
  echo "!! nginx -t lỗi, gỡ $CONFL"
  if [ -f "$CONFL.bak" ]; then mv "$CONFL.bak" "$CONFL"; else rm -f "$CONFL"; fi
  nginx -t && systemctl reload nginx
  exit 1
fi
systemctl reload nginx

echo
echo "✔ Xong. Mở https://portal.localhost (trình duyệt tự trỏ *.localhost về 127.0.0.1, không cần sửa file hosts)."
echo
echo "Kiểm tra hạn chế của php-fpm (không bắt buộc):"
systemctl show "php${PHPVER}-fpm" -p NoNewPrivileges -p ProtectSystem 2>/dev/null || true
echo "(NoNewPrivileges=yes sẽ chặn sudo từ portal; khi đó chạy: sudo systemctl edit php${PHPVER}-fpm  và thêm NoNewPrivileges=no)"
