#!/usr/bin/env bash
# Cài Dev Portal (bản điều khiển) trong WSL2 Ubuntu.
# Chạy:  sudo bash install.sh
# Cần có sẵn trong cùng thư mục: index.php, devctl
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Hãy chạy bằng sudo: sudo bash install.sh"; exit 1; }
DEV_USER=${SUDO_USER:-}
[ -n "$DEV_USER" ] && [ "$DEV_USER" != root ] || { echo "Chạy bằng 'sudo' từ user thường (không phải root thật)."; exit 1; }

HERE=$(cd "$(dirname "$0")" && pwd)
DEV_HOME=$(getent passwd "$DEV_USER" | cut -d: -f6)
SITES_DIR=${SITES_DIR:-$DEV_HOME/workspace/projects/laravel}
PORTAL_DIR=${PORTAL_DIR:-$DEV_HOME/workspace/tools/devportal}
CERT=$DEV_HOME/.certs/test.pem
KEY=$DEV_HOME/.certs/test-key.pem

[ -f "$HERE/index.php" ] && [ -f "$HERE/devctl" ] || { echo "Thiếu index.php hoặc devctl cạnh install.sh"; exit 1; }
command -v nginx >/dev/null || { echo "Chưa cài nginx"; exit 1; }
command -v systemd-run >/dev/null || { echo "Không có systemd-run: bật systemd=true trong /etc/wsl.conf rồi wsl --shutdown"; exit 1; }

echo "▶ 1/6 Cấu hình /etc/devportal.conf"
cat >/etc/devportal.conf <<EOF
DEV_USER=$DEV_USER
DEV_HOME=$DEV_HOME
SITES_DIR=$SITES_DIR
EOF
chown root:root /etc/devportal.conf
chmod 644 /etc/devportal.conf

echo "▶ 2/6 Cài devctl (thuộc root, chỉ root ghi được)"
install -o root -g root -m 755 "$HERE/devctl" /usr/local/bin/devctl
install -d -o root -g root -m 755 /etc/devportal /var/lib/devportal/jobs

echo "▶ 3/6 Cho phép $DEV_USER chạy đúng một lệnh với sudo, không hỏi mật khẩu"
SUDOERS=/etc/sudoers.d/devportal
TMP=$(mktemp)
echo "$DEV_USER ALL=(root) NOPASSWD: /usr/local/bin/devctl" >"$TMP"
visudo -cf "$TMP" >/dev/null
install -o root -g root -m 440 "$TMP" "$SUDOERS"
rm -f "$TMP"

echo "▶ 4/6 Chuyển 'map \$site \$php_sock' sang file do devctl quản lý"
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

echo "▶ 5/6 Cài portal vào $PORTAL_DIR"
install -d -o "$DEV_USER" -g "$DEV_USER" -m 755 "$PORTAL_DIR"
install -o "$DEV_USER" -g "$DEV_USER" -m 644 "$HERE/index.php" "$PORTAL_DIR/index.php"
install -d -o "$DEV_USER" -g "$DEV_USER" -m 700 "$DEV_HOME/.devportal" "$DEV_HOME/.devportal/jobs" "$DEV_HOME/.devportal/trash"

echo "▶ 6/6 Cấu hình nginx cho portal.test"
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
    server_name portal.test;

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
nginx -t
systemctl reload nginx

echo
echo "✔ Xong. Việc còn lại trên Windows (PowerShell quyền Admin), nếu chưa có:"
echo '    Add-Content C:\Windows\System32\drivers\etc\hosts "127.0.0.1 portal.test"'
echo '    ipconfig /flushdns'
echo "Rồi mở https://portal.test"
echo
echo "Kiểm tra hạn chế của php-fpm (không bắt buộc):"
systemctl show "php${PHPVER}-fpm" -p NoNewPrivileges -p ProtectSystem 2>/dev/null || true
echo "(NoNewPrivileges=yes sẽ chặn sudo từ portal; khi đó chạy: sudo systemctl edit php${PHPVER}-fpm  và thêm NoNewPrivileges=no)"
