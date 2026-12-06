#!/usr/bin/env bash
# Kiểm tra nhanh Dev Portal sau khi sửa code (chỉ đọc, không thay đổi hệ thống).
# Chạy: bash tests/smoke.sh   (BASE mặc định https://portal.localhost)
set -uo pipefail
cd "$(dirname "$0")/.."
BASE=${BASE:-https://portal.localhost}
# WSL chưa chắc phân giải được *.localhost (cần libnss-myhostname): trỏ thẳng về 127.0.0.1
HOSTN=$(printf '%s' "$BASE" | sed -E 's#^https?://([^/:]+).*#\1#')
curl() { command curl --resolve "$HOSTN:443:127.0.0.1" --resolve "$HOSTN:80:127.0.0.1" "$@"; }
pass=0 fail=0
ok()  { echo "  ✔ $1"; pass=$((pass + 1)); }
bad() { echo "  ✘ $1"; fail=$((fail + 1)); }

echo "▶ Cú pháp PHP"
while IFS= read -r f; do
  if php -l "$f" >/dev/null 2>&1; then ok "$f"; else bad "$f: $(php -l "$f" 2>&1 | head -1)"; fi
done < <(find . -name '*.php' -not -path './.git/*' | sort)

echo "▶ Cú pháp JS (ES module)"
if command -v node >/dev/null; then
  while IFS= read -r f; do
    tmp=$(mktemp --suffix=.mjs); cp "$f" "$tmp"
    if node --check "$tmp" 2>/dev/null; then ok "$f"; else bad "$f"; fi
    rm -f "$tmp"
  done < <(find assets/js -name '*.js' | sort)
else
  echo "  (bỏ qua: không có node)"
fi

echo "▶ Không truy cập trực tiếp được lib/ và collector"
for p in lib/bootstrap.php lib/probes.php lib/actions.php lib/store.php lib/procs.php lib/diskusage.php lib/hosts.php lib/laravel.php lib/workspace.php lib/dbtools.php collector.php du.php; do
  [ -f "$p" ] || continue
  code=$(curl -sk -o /dev/null -w '%{http_code}' "$BASE/$p")
  [ "$code" = 404 ] || [ "$code" = 403 ] && ok "$p → $code" || bad "$p → $code (cần 403/404)"
done

# json <part+query> <biểu thức PHP trên $j phải đúng>
json() {
  local q=$1 expr=$2 body
  body=$(curl -sk --max-time 30 "$BASE/?part=$q")
  if printf '%s' "$body" | php -r '$j = json_decode(stream_get_contents(STDIN), true); exit(is_array($j) && ('"$expr"') ? 0 : 1);'; then
    ok "?part=$q"
  else
    bad "?part=$q → $(printf '%s' "$body" | head -c 200)"
  fi
}

echo "▶ API đọc"
json live     'isset($j["system"]["mem_total"], $j["services"], $j["ports"], $j["mysql"], $j["redis"])'
json static   'isset($j["php"]["versions"], $j["sites"]["items"], $j["tools"], $j["logs"])'
json 'job&id=bad' '$j["ok"] === false'
json 'log&src=nginx-error&n=10' 'array_key_exists("ok", $j)'
json 'nope'   '$j["ok"] === false'
if [ -f lib/store.php ]; then
  json 'history&m=cpu.pct,mem.used&range=1h' '$j["ok"] === true && is_array($j["ts"]) && isset($j["series"]["cpu.pct"])'
  json 'history&m=svc.mem.*&range=24h'       '$j["ok"] === true && is_array($j["series"])'
  json 'history&m=cpu.pct&range=bad'         '$j["ok"] === false'
  json 'settings'  '$j["ok"] === true && isset($j["general"]["health_every"], $j["alerts"]["svc_down"], $j["store"]["bytes"])'
  json 'alerts'    '$j["ok"] === true && is_array($j["open"]) && is_array($j["history"])'
  json 'sitestats' 'isset($j["items"], $j["cert"])'
  json 'projects'  'isset($j["items"], $j["other"]) && count($j["items"]) > 0'
  json 'nginx'     '$j["ok"] === true && count($j["files"]) > 0'
  json 'nginx-file&dir=conf.d&name=portal.conf' '$j["ok"] === true && str_contains($j["content"], "portal.localhost")'
  json 'nginx-file&dir=conf.d&name=../../passwd' '$j["ok"] === false'
  json 'nginx-file&dir=etc&name=passwd'          '$j["ok"] === false'
  json 'hosts'     'array_key_exists("missing", $j) && is_array($j["items"])'
  json 'procs'     '$j["ok"] === true && is_array($j["units"]) && is_array($j["projects"])'
  json 'proc-log&unit=../../etc/passwd'          '$j["ok"] === false'
  json 'proc-log&unit=nginx.service'             '$j["ok"] === false'
  json 'ports'     '$j["ok"] === true && count($j["items"]) > 0 && isset($j["items"][0]["port"], $j["items"][0]["killable"])'
  json 'du'        '$j["ok"] === true && isset($j["disk"]["avail"])'
  json 'laravel'   '$j["ok"] === true && is_array($j["apps"]) && isset($j["cmds"]["migrate"])'
  json 'laravel-env&id=/etc'                     '$j["ok"] === false'
  json 'laravel-log&id=/etc/passwd'              '$j["ok"] === false'
  json 'git'       '$j["ok"] === true && is_array($j["items"]) && array_key_exists("distro", $j)'
  json 'certs'     '$j["ok"] === true && is_array($j["sans"]) && is_array($j["uncovered"])'
  json 'db-extra'  '$j["ok"] === true && is_array($j["backups"]) && isset($j["slow"], $j["auto"])'
fi

echo "▶ Trang HTML và tài nguyên tĩnh"
html=$(curl -sk "$BASE/")
grep -q 'name="token"' <<<"$html" && ok "index có token" || bad "index thiếu token"
for a in $(grep -oE '(href|src)="assets/[^"?]+' <<<"$html" | sed -E 's/^(href|src)="//'); do
  code=$(curl -sk -o /dev/null -w '%{http_code}' "$BASE/$a")
  [ "$code" = 200 ] && ok "$a" || bad "$a → $code"
done

for a in assets/js/core.js assets/js/dashboard.js assets/js/alerts.js assets/js/settings.js assets/js/nginx.js assets/js/projects.js assets/js/procs.js assets/js/disk.js assets/js/laravel.js assets/js/db.js assets/vendor/uPlot.esm.js; do
  [ -f "$a" ] || continue
  code=$(curl -sk -o /dev/null -w '%{http_code}' "$BASE/$a")
  [ "$code" = 200 ] && ok "$a" || bad "$a → $code"
done

echo "▶ Bộ kiểm tra cấu hình nginx (nginx-validate.pl)"
v() { printf '%s' "$2" | perl nginx-validate.pl >/dev/null; rc=$?; [ "$rc" = "$1" ] && ok "$3" || bad "$3 (mã $rc)"; }
for f in /etc/nginx/conf.d/*.conf /etc/nginx/sites-available/*; do [ -f "$f" ] && v 0 "$(cat "$f")" "chấp nhận file thật $(basename "$f")"; done
v 1 'server { access_log /etc/cron.d/x; }'          'chặn access_log ngoài /var/log/nginx'
v 1 'server { error_log "/root/x" debug; }'          'chặn error_log trong nháy'
v 1 'server{listen 80;}load_module x.so;'            'chặn load_module'
v 1 'server { client_body_temp_path /etc/x; }'       'chặn *_temp_path'
v 1 'proxy_cache_path /etc/x keys_zone=a:1m;'        'chặn *_cache_path'
v 1 'include ../../etc/shadow;'                      'chặn include có ..'
v 1 'include /home/x/*.conf;'                        'chặn include ngoài /etc/nginx'
v 1 'server { perl_set $x "sub{}"; }'                'chặn perl_*'
v 1 'server { listen 80;'                            'chặn thiếu }'
v 0 'server { return 200 "a;b # access_log /x"; }'   'chuỗi có ; và # không gây lỗi'

echo "▶ Bảo vệ thao tác ghi"
code=$(curl -sk -o /dev/null -w '%{http_code}' -X POST "$BASE/?act=nginx-test")
[ "$code" = 403 ] && ok "POST thiếu token → 403" || bad "POST thiếu token → $code"
for a in proc port-kill du-clean cache-clean hosts-add artisan env-save db-restore cert-regen open-explorer open-terminal slow-set; do
  code=$(curl -sk -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/?act=$a")
  [ "$code" = 403 ] && ok "POST $a thiếu token → 403" || bad "POST $a thiếu token → $code"
done
code=$(curl -sk -o /dev/null -w '%{http_code}' "$BASE/?act=nginx-test")
[ "$code" = 405 ] && ok "GET ?act → 405" || bad "GET ?act → $code"
code=$(curl -sk -o /dev/null -w '%{http_code}' -H 'Host: evil.test' "$BASE/")
[ "$code" != 200 ] && ok "Host lạ bị chặn ($code)" || bad "Host lạ → 200"

echo
echo "Kết quả: $pass đạt, $fail lỗi"
[ "$fail" -eq 0 ]
