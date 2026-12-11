#!/usr/bin/env bash
# VPS Portal: cài / cập nhật agent (vpsctl) lên VPS, chạy từ máy local (WSL).
#   bash vps/agent/install-remote.sh <ssh-đích> [--port N]
# <ssh-đích>: tên Host trong ~/.ssh/config (vd srv143) hoặc user@ip. Dùng quyền SSH sẵn có của bạn
# (root, hoặc user có sudo: sẽ hỏi mật khẩu sudo trên VPS).
#
# Việc làm:
#   1. tạo key riêng của dashboard ~/.vpsportal/id_ed25519 (nếu chưa có);
#   2. đẩy vpsctl + bootstrap.sh lên thư mục tạm trên VPS;
#   3. chạy bootstrap.sh: tạo user panel, sudoers chỉ cho vpsctl, cài /usr/local/bin/vpsctl;
#   4. thử kết nối bằng key của dashboard: ssh panel@vps sudo -n vpsctl ping.
set -euo pipefail

TARGET=${1:-}
[ -n "$TARGET" ] && [ "${TARGET:0:1}" != "-" ] || { sed -n '2,6p' "$0"; exit 2; }
shift
PORT_OPT=()
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT_OPT=(-p "$2"); shift 2 ;;
    *) echo "tham số lạ: $1" >&2; exit 2 ;;
  esac
done

HERE=$(cd "$(dirname "$0")" && pwd)
DATA=${VPSPORTAL_DATA:-$HOME/.vpsportal}
KEY=$DATA/id_ed25519
install -d -m 700 "$DATA"
if [ ! -f "$KEY" ]; then
  echo "▶ Tạo key cho dashboard: $KEY"
  ssh-keygen -q -t ed25519 -N '' -C "vps-portal@$(hostname)" -f "$KEY"
fi
PUB=$(cat "$KEY.pub")

echo "▶ Đẩy agent lên $TARGET"
RDIR=$(ssh "${PORT_OPT[@]}" "$TARGET" 'mktemp -d /tmp/vpsportal.XXXXXX')
[[ "$RDIR" =~ ^/tmp/vpsportal\.[A-Za-z0-9]+$ ]] || { echo "mktemp trên VPS trả về lạ: $RDIR" >&2; exit 1; }
tar -C "$HERE" -cf - vpsctl bootstrap.sh | ssh "${PORT_OPT[@]}" "$TARGET" "tar -C $RDIR -xf -"

echo "▶ Chạy bootstrap trên VPS"
# -t: để sudo hỏi được mật khẩu nếu user không phải root
ssh -t "${PORT_OPT[@]}" "$TARGET" "
  if [ \"\$(id -u)\" -eq 0 ]; then S=; else S=sudo; fi
  \$S bash $RDIR/bootstrap.sh --pubkey $(printf '%q' "$PUB") --vpsctl $RDIR/vpsctl; rc=\$?
  rm -rf $RDIR; exit \$rc"

# Địa chỉ thật (HostName/Port) của đích, để dashboard tự nối bằng user panel
HOSTNAME_REAL=$(ssh -G "${PORT_OPT[@]}" "$TARGET" | awk '$1=="hostname"{print $2}')
PORT_REAL=$(ssh -G "${PORT_OPT[@]}" "$TARGET" | awk '$1=="port"{print $2}')

echo "▶ Thử kết nối bằng key của dashboard (user panel)"
if out=$(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new \
          -o UserKnownHostsFile="$DATA/known_hosts" -p "$PORT_REAL" "panel@$HOSTNAME_REAL" \
          sudo -n /usr/local/bin/vpsctl ping 2>&1); then
  echo "   $out"
  echo
  echo "✔ Xong. Vào https://vps.localhost → Thêm server: host $HOSTNAME_REAL, cổng $PORT_REAL, user panel."
else
  echo "!! Không kết nối được bằng user panel: $out" >&2
  echo "   Kiểm tra AllowUsers trong sshd_config, firewall, hoặc chạy lại script." >&2
  exit 1
fi
