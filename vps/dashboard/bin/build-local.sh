#!/bin/bash
# VPS Portal: build frontend của app ở máy local (WSL) rồi đóng gói tar.gz để dashboard tải lên VPS.
#   build-local.sh <work> <repo> <sha> <build_dir> <build_cmd> <out> <artifact>
# - <work>/src   : bản clone dùng lại giữa các lần build (giữ node_modules cho nhanh)
# - <work>/env/  : file env công khai lấy từ VPS (vd frontend/.env.production), chép đè vào mã nguồn
# Repo dạng git@github.com:o/r.git được đổi sang https để dùng đăng nhập GitHub sẵn có (gh auth).
set -euo pipefail
work=$1 repo=$2 sha=$3 bdir=$4 bcmd=$5 out=$6 artifact=$7

export PATH="$HOME/.local/share/fnm/aliases/default/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
export CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 GIT_TERMINAL_PROMPT=0
[[ $repo =~ ^git@([^:]+):(.+)$ ]] && repo="https://${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
src=$work/src

echo "▶ 1. Mã nguồn $repo @ ${sha:0:10}"
if [ ! -d "$src/.git" ]; then
  git clone --quiet --no-checkout "$repo" "$src"
fi
git -C "$src" remote set-url origin "$repo"
git -C "$src" fetch --quiet --prune origin
git -C "$src" checkout --quiet -f --detach "$sha"
git -C "$src" clean -q -ffdx -e node_modules
git -C "$src" log -1 --format='  %h %ci %s'
if [ -d "$work/env" ]; then
  (cd "$work/env" && find . -type f | sed 's|^\./|  env: |')
  cp -a "$work/env/." "$src/"
fi

cd "$src/$bdir"
echo "▶ 2. Cài gói ($(node -v), $(pwd))"
if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile
elif [ -f package-lock.json ]; then npm ci
elif [ -f yarn.lock ]; then yarn install --frozen-lockfile
else npm install
fi

echo "▶ 3. Build: $bcmd"
# shellcheck disable=SC2086  # bcmd đã qua kiểm tra ký tự, tách theo khoảng trắng có chủ ý
$bcmd

cd "$src"
[ -f "$out/index.html" ] || { echo "✘ không thấy $out/index.html sau khi build"; exit 1; }
mkdir -p "$(dirname "$artifact")"
tar -C "$out" -czf "$artifact" .
echo "▶ 4. Đóng gói: $(du -h "$artifact" | cut -f1), $(find "$out" -type f | wc -l) file"
echo "::artifact $artifact"
