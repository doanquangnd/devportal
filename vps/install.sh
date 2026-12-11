#!/usr/bin/env bash
# VPS Portal: cài dashboard trong WSL (https://vps.localhost), chạy bằng user thường:
#   bash vps/install.sh
# Cần Dev Portal (wsl/) đã cài: dùng `sudo -n devctl` để ghi file nginx (có kiểm tra nginx -t + hoàn tác)
# và chứng chỉ mkcert ~/.certs/dev.pem.
set -euo pipefail

[ "$(id -u)" -ne 0 ] || { echo "Chạy bằng user thường (không sudo)."; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
DASH=$HERE/dashboard
HOST=vps.localhost
DEVCTL=/usr/local/bin/devctl
CERT=$HOME/.certs/dev.pem
KEY=$HOME/.certs/dev-key.pem
CONF=vps-portal.conf
PHPSOCK=$(ls /run/php/php*-fpm.sock 2>/dev/null | sort -V | tail -n1)

[ -x "$DEVCTL" ] && sudo -n "$DEVCTL" nginx-test >/dev/null 2>&1 \
  || { echo "Cần Dev Portal (wsl/install.sh) để có devctl chạy không mật khẩu."; exit 1; }
[ -n "$PHPSOCK" ] || { echo "Không thấy socket php-fpm trong /run/php"; exit 1; }
command -v ssh >/dev/null && command -v ssh-keygen >/dev/null || { echo "Thiếu openssh-client"; exit 1; }

echo "▶ 1/3 Thư mục dữ liệu ~/.vpsportal (key SSH, known_hosts, danh sách server)"
install -d -m 700 "$HOME/.vpsportal" "$HOME/.vpsportal/cm" "$HOME/.vpsportal/cache"
[ -f "$HOME/.vpsportal/id_ed25519" ] || ssh-keygen -q -t ed25519 -N '' -C "vps-portal@$(hostname)" -f "$HOME/.vpsportal/id_ed25519"

echo "▶ 2/3 Chứng chỉ HTTPS cho $HOST"
if [ -f "$CERT" ] && openssl x509 -in "$CERT" -noout -ext subjectAltName 2>/dev/null | grep -q "DNS:$HOST\b"; then
  echo "   đã có trong $CERT"
elif command -v mkcert >/dev/null; then
  # giữ mọi tên cũ trong chứng chỉ, thêm $HOST
  names=$( { [ -f "$CERT" ] && openssl x509 -in "$CERT" -noout -ext subjectAltName | tail -n +2 | tr ',' '\n' \
            | sed -E 's/^ *(DNS|IP Address)://' | grep -v '^\*\.'; echo localhost; echo 127.0.0.1; echo "$HOST"; } | sort -u)
  (cd "$HOME/.certs" && mkcert -cert-file dev.pem.new -key-file dev-key.pem.new $names >/dev/null 2>&1)
  [ -f "$CERT" ] && cp -p "$CERT" "$CERT.bak" && cp -p "$KEY" "$KEY.bak"
  mv "$CERT.new" "$CERT"; mv "$KEY.new" "$KEY"; chmod 644 "$CERT"; chmod 600 "$KEY"
  echo "   đã tạo lại $CERT với: $(echo $names)"
else
  echo "   !! chưa có mkcert: chỉ bật HTTP"
fi

echo "▶ 3/3 nginx: /etc/nginx/conf.d/$CONF"
SSL=""
[ -f "$CERT" ] && SSL="    listen 443 ssl;
    ssl_certificate     $CERT;
    ssl_certificate_key $KEY;"
sudo -n "$DEVCTL" nginx-conf save conf.d "$CONF" <<EOF
# VPS Portal (tạo bởi vps/install.sh). Chỉ cho phép từ chính máy này.
server {
    listen 80;
$SSL
    server_name $HOST;

    root $DASH;
    index index.php;

    allow 127.0.0.1;
    allow ::1;
    deny all;

    location ~ ^/(lib|tests|bin)/ { deny all; }
    location ~ /\. { deny all; }
    location / { try_files \$uri /index.php?\$query_string; }
    location ~ \.php\$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:$PHPSOCK;
        fastcgi_read_timeout 120s;
    }
}
EOF

echo
echo "✔ Xong. Mở https://$HOST"
echo "  Chuẩn bị VPS: bash $HERE/agent/install-remote.sh <ssh-đích>"
