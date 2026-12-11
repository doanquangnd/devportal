#!/usr/bin/env bash
# VPS Portal: khởi tạo VPS lần đầu / cập nhật vpsctl. Chạy trên VPS bằng root:
#   sudo bash bootstrap.sh --pubkey 'ssh-ed25519 AAAA… vps-portal' [--vpsctl ./vpsctl]
# (thường không chạy tay: dùng install-remote.sh từ máy local).
#
# KHÔNG đụng cấu hình hay dịch vụ có sẵn. Chỉ:
#   - tạo user "panel" (không mật khẩu, chỉ đăng nhập bằng key của dashboard);
#   - cho panel chạy đúng một lệnh với sudo: /usr/local/bin/vpsctl;
#   - cài /usr/local/bin/vpsctl và thư mục /var/lib/vpsctl.
# Chạy lại bao nhiêu lần cũng được (cập nhật vpsctl, thêm key mới).
set -euo pipefail

PANEL_USER=panel
VPSCTL_SRC=
PUBKEY=
while [ $# -gt 0 ]; do
  case "$1" in
    --pubkey) PUBKEY=$2; shift 2 ;;
    --vpsctl) VPSCTL_SRC=$2; shift 2 ;;
    *) echo "tham số lạ: $1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "Cần chạy bằng root (sudo)." >&2; exit 1; }
HERE=$(cd "$(dirname "$0")" && pwd)
VPSCTL_SRC=${VPSCTL_SRC:-$HERE/vpsctl}
[ -f "$VPSCTL_SRC" ] || { echo "Không thấy $VPSCTL_SRC" >&2; exit 1; }

. /etc/os-release
echo "▶ Hệ điều hành: $PRETTY_NAME"
case "$ID:$VERSION_ID" in
  ubuntu:22.04 | ubuntu:24.04) ;;
  *) echo "   !! Mới thử trên Ubuntu 22.04/24.04, bản này có thể không chạy đúng." ;;
esac
command -v python3 >/dev/null || { echo "Thiếu python3 (apt install python3)." >&2; exit 1; }

if [ -n "$PUBKEY" ]; then
  # chỉ nhận một dòng public key ed25519/ecdsa/rsa, không có tùy chọn phía trước
  printf '%s' "$PUBKEY" | grep -Eq '^(ssh-ed25519|ecdsa-sha2-nistp(256|384|521)|ssh-rsa) [A-Za-z0-9+/=]{40,} ?[A-Za-z0-9@._ -]{0,80}$' \
    || { echo "Public key không hợp lệ." >&2; exit 1; }
fi

echo "▶ User $PANEL_USER"
if ! id "$PANEL_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash --comment "VPS Portal (chỉ chạy vpsctl)" "$PANEL_USER"
  passwd -l "$PANEL_USER" >/dev/null   # không có mật khẩu: chỉ vào bằng key
  echo "   đã tạo"
else
  echo "   đã có"
fi
PHOME=$(getent passwd "$PANEL_USER" | cut -d: -f6)
install -d -o "$PANEL_USER" -g "$PANEL_USER" -m 700 "$PHOME/.ssh"
AK=$PHOME/.ssh/authorized_keys
touch "$AK"; chown "$PANEL_USER:$PANEL_USER" "$AK"; chmod 600 "$AK"
if [ -n "$PUBKEY" ]; then
  KEYBODY=$(printf '%s' "$PUBKEY" | awk '{print $2}')
  if grep -qF "$KEYBODY" "$AK"; then
    echo "   key đã có trong authorized_keys"
  else
    # restrict: không chuyển tiếp cổng/agent/X11, không cấp pty (dashboard không cần)
    printf 'restrict %s\n' "$PUBKEY" >>"$AK"
    echo "   đã thêm key (restrict)"
  fi
fi

echo "▶ Cài vpsctl"
install -o root -g root -m 755 "$VPSCTL_SRC" /usr/local/bin/vpsctl.new
python3 -m py_compile /usr/local/bin/vpsctl.new 2>/dev/null || { rm -f /usr/local/bin/vpsctl.new; echo "vpsctl lỗi cú pháp" >&2; exit 1; }
rm -rf /usr/local/bin/__pycache__
mv /usr/local/bin/vpsctl.new /usr/local/bin/vpsctl
install -d -o root -g root -m 700 /var/lib/vpsctl
echo "   $(/usr/local/bin/vpsctl version)"

echo "▶ sudoers: $PANEL_USER chỉ được chạy vpsctl"
SUD=/etc/sudoers.d/vpsctl
TMP=$(mktemp)
printf '# VPS Portal: user %s chỉ được chạy đúng lệnh này với quyền root\n%s ALL=(root) NOPASSWD: /usr/local/bin/vpsctl\nDefaults:%s !requiretty\n' \
  "$PANEL_USER" "$PANEL_USER" "$PANEL_USER" >"$TMP"
if visudo -cf "$TMP" >/dev/null; then
  install -o root -g root -m 440 "$TMP" "$SUD"
  echo "   OK"
else
  echo "!! visudo báo lỗi, không ghi $SUD" >&2; rm -f "$TMP"; exit 1
fi
rm -f "$TMP"

# Kiểm tra sshd có cho user panel đăng nhập bằng key không (AllowUsers/AllowGroups chặn thì báo)
if sshd -T 2>/dev/null | grep -Eqi '^(allowusers|allowgroups) '; then
  if ! sshd -T -C "user=$PANEL_USER,host=x,addr=127.0.0.1" 2>/dev/null | grep -qi "^allowusers.*\b$PANEL_USER\b"; then
    echo "   !! sshd_config có AllowUsers/AllowGroups: nhớ thêm '$PANEL_USER' rồi reload ssh."
  fi
fi

echo "✔ Xong. Dashboard kết nối bằng: ssh $PANEL_USER@<vps> sudo -n /usr/local/bin/vpsctl status"
