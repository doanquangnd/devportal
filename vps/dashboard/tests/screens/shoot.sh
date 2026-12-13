#!/usr/bin/env bash
# Chụp ảnh mọi trang của dashboard bằng Chromium headless, từ dữ liệu bịa trong fixtures.json.
# Không SSH, không đụng ~/.vpsportal: php -S chạy router.php với VPSPORTAL_DATA là một thư mục tạm.
#
# Biến môi trường:
#   CHROME     đường dẫn Chromium (mặc định: tự tìm trong ~/.cache/ms-playwright, rồi PATH)
#   SHOT_SET   smoke (chỉ Tổng quan, sáng, 1440) | full (mặc định: 12 trang x sáng/tối x 3 độ rộng = 72 ảnh)
#   SHOTS_DIR  thư mục ra (mặc định ${TMPDIR:-/tmp}/vpsportal-screens)
#   SHOT_DOM   =1 thì lưu thêm DOM sau khi vẽ (<tên>.html)
#   SHOT_PORT  cổng php -S (mặc định 8099)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DASH="$(cd "$HERE/../.." && pwd)"
ROUTER="$HERE/router.php"
PORT="${SHOT_PORT:-8099}"
OUT="${SHOTS_DIR:-${TMPDIR:-/tmp}/vpsportal-screens}"
SET="${SHOT_SET:-full}"

# ---- tìm Chromium
find_chrome() {
  if [ -n "${CHROME:-}" ]; then echo "$CHROME"; return 0; fi
  local c
  for c in "$HOME"/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell \
           "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64/chrome; do
    if [ -x "$c" ]; then echo "$c"; return 0; fi
  done
  for c in chromium chromium-browser google-chrome; do
    if command -v "$c" >/dev/null 2>&1; then command -v "$c"; return 0; fi
  done
  return 1
}
if ! CHROME_BIN="$(find_chrome)"; then
  echo "Không tìm thấy Chromium. Đặt biến CHROME trỏ tới chrome-headless-shell hoặc chromium." >&2
  exit 3
fi
command -v php >/dev/null 2>&1 || { echo "Cần php trong PATH." >&2; exit 3; }
command -v curl >/dev/null 2>&1 || { echo "Cần curl trong PATH." >&2; exit 3; }

mkdir -p "$OUT"
DATA="$(mktemp -d)"
SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then kill "$SERVER_PID" 2>/dev/null || true; wait "$SERVER_PID" 2>/dev/null || true; fi
  rm -rf "$DATA"
}
trap cleanup EXIT

# ---- máy chủ thử (loopback, dữ liệu tạm)
VPSPORTAL_DATA="$DATA" php -S "127.0.0.1:$PORT" -t "$DASH" "$ROUTER" >"$DATA/php.log" 2>&1 &
SERVER_PID=$!
ready=0
for _ in $(seq 1 50); do
  if curl -fsS -H 'Host: vps.localhost' "http://127.0.0.1:$PORT/?part=servers" >/dev/null 2>&1; then ready=1; break; fi
  kill -0 "$SERVER_PID" 2>/dev/null || break
  sleep 0.1
done
if [ "$ready" != 1 ]; then
  echo "php -S không trả lời trên cổng $PORT (đổi SHOT_PORT nếu cổng đang bận):" >&2
  cat "$DATA/php.log" >&2 || true
  exit 4
fi

# ---- danh sách ảnh: tên|hash
SLUGS=(
  "overview|#p=overview"
  "servers|#p=servers&srv=lab-a"
  "alerts|#p=alerts"
  "jobs|#p=jobs"
  "apps|#srv=lab-a&p=apps"
  "app|#srv=lab-a&p=app&app=notes-api&t=deploy"
  "monitor|#srv=lab-a&p=monitor"
  "monitor-old|#srv=lab-b&p=monitor"
  "services|#srv=lab-a&p=services"
  "install|#srv=lab-a&p=install"
  "backup|#srv=lab-a&p=backup"
  "security|#srv=lab-a&p=security"
)
THEMES=(light dark)
SIZES=("1440x900" "820x1180" "390x844")
if [ "$SET" = smoke ]; then
  SLUGS=("${SLUGS[0]}")
  THEMES=(light)
  SIZES=("1440x900")
fi

# một ảnh: slug theme WxH hash
shoot_one() {
  local slug="$1" theme="$2" size="$3" hash="$4"
  local name="$slug-$theme-${size%x*}"
  local prof; prof="$(mktemp -d)"
  local url="http://vps.localhost:$PORT/?shot_theme=$theme$hash"
  local common=(--no-sandbox --disable-gpu --hide-scrollbars "--user-data-dir=$prof"
    "--host-resolver-rules=MAP vps.localhost 127.0.0.1" "--window-size=${size/x/,}" --virtual-time-budget=6000)
  "$CHROME_BIN" "${common[@]}" "--screenshot=$OUT/$name.png" "$url" >/dev/null 2>&1 || true
  if [ "${SHOT_DOM:-0}" = 1 ]; then
    "$CHROME_BIN" "${common[@]}" --dump-dom "$url" >"$OUT/$name.html" 2>/dev/null || true
  fi
  rm -rf "$prof"
}
export -f shoot_one
export CHROME_BIN PORT OUT SHOT_DOM

jobs_list=()
for entry in "${SLUGS[@]}"; do
  slug="${entry%%|*}"; hash="${entry#*|}"
  for theme in "${THEMES[@]}"; do
    for size in "${SIZES[@]}"; do
      jobs_list+=("$slug"$'\t'"$theme"$'\t'"$size"$'\t'"$hash")
    done
  done
done

rm -f "$OUT"/*.png
printf '%s\n' "${jobs_list[@]}" | xargs -P 4 -d '\n' -I{} bash -c 'IFS=$'"'"'\t'"'"' read -r s t z h <<<"$1"; shoot_one "$s" "$t" "$z" "$h"' _ {}

# ---- kiểm tra: đủ file, không rỗng
missing=0
for line in "${jobs_list[@]}"; do
  IFS=$'\t' read -r s t z h <<<"$line"
  f="$OUT/$s-$t-${z%x*}.png"
  if [ ! -s "$f" ]; then echo "Thiếu hoặc rỗng: $f" >&2; missing=$((missing + 1)); fi
done
count="$(find "$OUT" -maxdepth 1 -name '*.png' | wc -l)"
echo "Ảnh nằm ở: $OUT ($count file PNG)"
[ "$missing" -eq 0 ] || { echo "$missing ảnh bị thiếu." >&2; exit 5; }
