<?php
declare(strict_types=1);

/* =====================================================================
 *  VPS PORTAL - quản lý VPS nhỏ từ xa (dashboard ở local, SSH vào VPS).
 *  Trên VPS chỉ có: user "panel" + sudo đúng một lệnh /usr/local/bin/vpsctl.
 *  Chỉ truy cập được từ localhost; mọi thao tác ghi cần token chống CSRF.
 * ===================================================================== */

define('VPSPORTAL', 1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/transport.php';
require __DIR__ . '/lib/build.php';
require __DIR__ . '/lib/ci.php';

if (PHP_SAPI !== 'cli') {
    if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
        http_response_code(403);
        exit('Forbidden');
    }
    $hostHeader = strtolower((string) preg_replace('/:\d+$/', '', (string) ($_SERVER['HTTP_HOST'] ?? '')));
    if (!in_array($hostHeader, PORTAL_HOSTS, true)) {
        http_response_code(403);
        exit('Host không hợp lệ (chống DNS rebinding). Hãy mở bằng https://' . PORTAL_HOST);
    }
}

/** Server theo ?id= / body.id, hoặc báo lỗi. */
function needServer(string $id): array
{
    $s = preg_match(RE_SRV_ID, $id) ? server($id) : null;
    if ($s === null) {
        fail('không có server ' . $id);
    }
    return $s;
}

function needApp(string $a): string
{
    preg_match('/^[a-z][a-z0-9-]{1,30}$/', $a) || fail('tên app không hợp lệ');
    return $a;
}

/** Token chuỗi deploy tùy chọn: '' nếu không gửi, fail nếu sai dạng. */
function optChain(array $in): string
{
    $c = (string) ($in['chain'] ?? '');
    ($c === '' || preg_match(RE_CHAIN, $c)) || fail('token chuỗi deploy không hợp lệ');
    return $c;
}

function needRel(string $r): string
{
    preg_match('/^\d{8}-\d{6}-[0-9a-f]{7}$/', $r) || fail('mã release không hợp lệ');
    return $r;
}

/* ---------- API đọc (GET ?part=...) ---------- */
$part = $_GET['part'] ?? '';
if ($part !== '') {
    switch ($part) {
        case 'servers':
            $list = [];
            foreach (servers() as $s) {
                $c = cacheGet($s['id']);
                $list[] = $s + [
                    'fingerprint' => hostKeyFingerprint($s),
                    'last'        => $c ? ['time' => $c['time'] ?? null, 'hostname' => $c['os']['hostname'] ?? null, 'os' => $c['os']['name'] ?? null,
                           'version' => $c['version'] ?? null, 'types' => $c['types'] ?? null] : null,
                ];
            }
            $pub = is_file(sshKey() . '.pub') ? trim((string) file_get_contents(sshKey() . '.pub')) : null;
            out(['ok' => true, 'servers' => $list, 'pubkey' => $pub, 'installer' => realpath(__DIR__ . '/../agent/install-remote.sh') ?: null, 'persist' => SSH_PERSIST]);

        case 'status':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $r = vpsctl($s, ['status'], 40);
            if ($r['ok']) {
                cachePut($s['id'], $r);
                out($r + ['live' => true]);
            }
            $c = cacheGet($s['id']);
            out(['ok' => false, 'error' => $r['error'] ?? 'lỗi', 'conn' => $r['conn'] ?? false, 'cached' => $c]);

        case 'inventory':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $r = vpsctl($s, ['inventory'], 60);
            if ($r['ok']) {
                cachePut($s['id'] . '.inventory', $r + ['time' => time()]);
                out($r);
            }
            out(['ok' => false, 'error' => $r['error'] ?? 'lỗi', 'cached' => cacheGet($s['id'] . '.inventory')]);

        case 'audit':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['audit'], 60));

        case 'leftovers':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['leftovers'], 150));   // du thư mục cũ ~900 MB có thể chậm

        case 'trash':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['trash-list'], 30));

        case 'jobs':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['jobs'], 20));

        case 'job':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $j = (string) ($_GET['job'] ?? '');
            if (!preg_match(RE_JOB_ID, $j)) {
                fail('mã job không hợp lệ');
            }
            out(vpsctl($s, ['job-status', $j, (string) max(0, (int) ($_GET['off'] ?? 0))], 20));

        case 'logs':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $kind = (string) ($_GET['kind'] ?? '');
            $name = (string) ($_GET['name'] ?? '');
            if (!in_array($kind, ['unit', 'file'], true) || !preg_match(RE_ARG, $name)) {
                fail('nguồn log không hợp lệ');
            }
            out(vpsctl($s, ['logs', $kind, $name, (string) max(10, min(2000, (int) ($_GET['n'] ?? 200)))], 30));

        case 'apps':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['apps'], 30));

        case 'app':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $r = vpsctl($s, ['app-get', needApp((string) ($_GET['app'] ?? ''))], 30);
            if ($r['ok'] && !empty($r['ci']['enabled'])) {   // workflow để xem lại / chép (không chứa bí mật)
                $r['ci']['workflow'] = ciWorkflow($r['spec'], $r['ci']['scan'] ?? []);
                $r['ci']['path'] = '.github/workflows/vpsportal-' . $r['spec']['name'] . '.yml';
                $r['ci']['repo'] = ciRepoSlug($r['spec']['repo'] ?? null);
            }
            out($r);

        case 'app-logs':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $kind = (string) ($_GET['kind'] ?? '');
            if (!in_array($kind, ['app', 'access', 'error'], true)) {
                fail('nguồn log không hợp lệ');
            }
            out(vpsctl($s, ['app-logs', needApp((string) ($_GET['app'] ?? '')), $kind, (string) max(10, min(2000, (int) ($_GET['n'] ?? 300)))], 30));

        case 'app-scan':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $u = (string) ($_GET['unit'] ?? '');
            if (!preg_match(RE_ARG, $u)) {
                fail('unit không hợp lệ');
            }
            out(vpsctl($s, ['app-scan', $u], 60));

        case 'metrics':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $rg = (string) ($_GET['range'] ?? '1h');
            in_array($rg, ['1h', '6h', '24h', '7d'], true) || fail('khoảng không hợp lệ');
            out(vpsctl($s, ['metrics', $rg], 60));

        case 'alerts':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['alerts'], 20));

        case 'backups':
            $s = needServer((string) ($_GET['id'] ?? ''));
            $r = vpsctl($s, ['backups'], 30);
            $last = @file_get_contents(dataDir('backups') . "/{$s['id']}/.last-sync");
            out($r + ['local' => localBackups($s['id']), 'local_dir' => dataDir('backups') . '/' . $s['id'], 'last_sync' => $last ? (int) $last : null]);

        case 'calls':
            // nhật ký gọi agent (AGLOG-01): n kẹp 1-200, bộ lọc chỉ all|refused, agent kiểm lại lần nữa
            $s = needServer((string) ($_GET['id'] ?? ''));
            $n = max(1, min(200, (int) ($_GET['n'] ?? 50)));
            $filter = (string) ($_GET['filter'] ?? 'all');
            in_array($filter, ['all', 'refused'], true) || fail('bộ lọc không hợp lệ');
            out(vpsctl($s, ['calls', (string) $n, $filter], 20));

        case 'commands':
            $s = needServer((string) ($_GET['id'] ?? ''));
            out(vpsctl($s, ['commands'], 20));

        case 'ljob':
            $j = (string) ($_GET['job'] ?? '');
            if (!preg_match(RE_LJOB, $j)) {
                fail('mã job không hợp lệ');
            }
            out(ljobStatus($j, max(0, (int) ($_GET['off'] ?? 0))));

        default:
            fail('bad request', 400);
    }
}

/* ---------- API ghi (POST ?act=...) ---------- */
$act = $_GET['act'] ?? '';
if ($act !== '') {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        fail('chỉ nhận POST', 405);
    }
    if (!hash_equals(portalToken(), (string) ($_SERVER['HTTP_X_PORTAL_TOKEN'] ?? ''))) {
        fail('Token không hợp lệ. Tải lại trang.', 403);
    }
    $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '' && !in_array(strtolower((string) parse_url($origin, PHP_URL_HOST)), PORTAL_HOSTS, true)) {
        fail('Origin không hợp lệ', 403);
    }
    $in = json_decode((string) file_get_contents('php://input'), true);
    $in = is_array($in) ? $in : [];
    switch ($act) {
        case 'key-create':
            $pub = sshEnsureKey();
            $pub ? out(['ok' => true, 'pubkey' => $pub, 'out' => 'Đã tạo key cho dashboard']) : fail('không tạo được key (ssh-keygen)');

        case 'server-save':
            [$s, $err] = serverValidate($in);
            if ($err !== null) {
                fail($err);
            }
            $old = server($s['id']);
            if ($old && empty($in['update'])) {
                fail('đã có server mã ' . $s['id']);
            }
            if ($old) {
                sshClose($old);   // host/cổng/user có thể đã đổi
            }
            serverSave($s) ? out(['ok' => true, 'id' => $s['id'], 'out' => 'Đã lưu ' . $s['name']]) : fail('không ghi được servers.json');

        case 'server-delete':
            $s = needServer((string) ($in['id'] ?? ''));
            sshClose($s);
            serverDelete($s['id']) ? out(['ok' => true, 'out' => 'Đã xóa ' . $s['name'] . ' khỏi dashboard (VPS không bị đụng tới)']) : fail('không ghi được servers.json');

        case 'server-test':
            $s = needServer((string) ($in['id'] ?? ''));
            $r = vpsctl($s, ['ping'], 20);
            if (!$r['ok']) {
                out(['ok' => false, 'out' => $r['error'] ?? 'lỗi', 'conn' => $r['conn'] ?? false]);
            }
            out(['ok' => true, 'out' => 'Kết nối OK (' . $r['_ms'] . ' ms), vpsctl chạy bằng ' . (($r['uid'] ?? -1) === 0 ? 'root' : 'uid ' . $r['uid']),
                 'fingerprint' => hostKeyFingerprint($s)]);

        case 'svc':
            $s = needServer((string) ($in['id'] ?? ''));
            $action = (string) ($in['action'] ?? '');
            $unit = (string) ($in['unit'] ?? '');
            if (!in_array($action, SVC_ACTIONS, true) || !preg_match(RE_ARG, $unit)) {
                fail('thao tác không hợp lệ');
            }
            $r = vpsctl($s, ['svc', $action, $unit], 130);
            out(['ok' => $r['ok'], 'out' => $r['ok'] ? $r['out'] : ($r['error'] ?? 'lỗi')]);

        case 'job':
            $s = needServer((string) ($in['id'] ?? ''));
            $kind = (string) ($in['kind'] ?? '');
            $params = array_map('strval', array_values((array) ($in['params'] ?? [])));
            if (!preg_match(RE_ARG, $kind) || count($params) > 20 || array_filter($params, static fn ($p) => !preg_match(RE_ARG, $p))) {
                fail('tham số không hợp lệ');
            }
            $chain = optChain($in);   // chuỗi deploy nhiều bước: cùng một token ở mọi bước (vpsctl giữ dấu deploy của app)
            $r = vpsctl($s, array_merge(['job-start', $kind], $params, $chain !== '' ? [$chain] : []), 30);
            out($r['ok'] ? ['ok' => true, 'job' => $r['job'], 'title' => $r['title']] : ['ok' => false, 'out' => $r['error'] ?? 'lỗi']);

        case 'app-save':
            $s = needServer((string) ($in['id'] ?? ''));
            if (!is_array($in['spec'] ?? null)) {
                fail('thiếu khai báo app');
            }
            $r = vpsctl($s, ['app-save'], 30, json_encode($in['spec'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            out($r['ok'] ? ['ok' => true, 'spec' => $r['spec'], 'out' => ($r['created'] ? 'Đã tạo app ' : 'Đã lưu app ') . $r['spec']['name']]
                : ['ok' => false, 'out' => $r['error'] ?? 'lỗi']);

        case 'app-power':
            $s = needServer((string) ($in['id'] ?? ''));
            $action = (string) ($in['action'] ?? '');
            if (!in_array($action, ['start', 'stop'], true)) {
                fail('thao tác không hợp lệ');
            }
            $r = vpsctl($s, ['app-power', needApp((string) ($in['app'] ?? '')), $action], 90);
            out(['ok' => $r['ok'], 'out' => $r['ok'] ? $r['out'] : ($r['error'] ?? 'lỗi')]);

        case 'app-build':
            // build frontend ở máy này: lấy khai báo + file env công khai từ VPS, chạy bin/build-local.sh nền
            $s = needServer((string) ($in['id'] ?? ''));
            $app = needApp((string) ($in['app'] ?? ''));
            $rel = needRel((string) ($in['rel'] ?? ''));
            $g = vpsctl($s, ['app-get', $app], 30);
            if (!$g['ok']) {
                fail($g['error'] ?? 'lỗi');
            }
            $spec = $g['spec'];
            $relInfo = null;
            foreach ($g['releases'] as $r) {
                if ($r['id'] === $rel) {
                    $relInfo = $r;
                }
            }
            if (!$spec['build'] || !$spec['repo'] || !$relInfo || !preg_match('/^[0-9a-f]{40}$/', (string) ($relInfo['sha'] ?? ''))) {
                fail('app không build ở local, hoặc release không có');
            }
            $env = vpsctl($s, ['app-buildenv', $app], 30);
            if (!$env['ok']) {
                fail($env['error'] ?? 'lỗi');
            }
            $work = buildWork($s['id'], $app);
            $ed = "$work/env";
            if (is_dir($ed)) {
                runArgv(['rm', '-rf', '--', $ed], 20);
            }
            foreach ($env['files'] as $rp => $txt) {
                if (!preg_match('#^(?!/)(?!.*(^|/)\.\.(/|$))[A-Za-z0-9._@/-]{1,200}$#', (string) $rp)) {
                    fail('đường dẫn env không hợp lệ');
                }
                @mkdir(dirname("$ed/$rp"), 0700, true);
                file_put_contents("$ed/$rp", (string) $txt);
            }
            $b = $spec['build'];
            $r = startLocalBuild("$app @ " . substr($relInfo['sha'], 0, 10), [
                $work, $spec['repo'], $relInfo['sha'], $b['dir'], $b['cmd'], $b['out'], artifactPath($s['id'], $app, $rel),
            ]);
            out($r['ok'] ? ['ok' => true, 'ljob' => $r['job'], 'title' => "Build $app ở máy local"] : ['ok' => false, 'out' => $r['error']]);

        case 'app-upload':
            $s = needServer((string) ($in['id'] ?? ''));
            $app = needApp((string) ($in['app'] ?? ''));
            $rel = needRel((string) ($in['rel'] ?? ''));
            $f = artifactPath($s['id'], $app, $rel);
            if (!is_file($f)) {
                fail('chưa có bản build ' . $rel . ' ở máy local');
            }
            $chain = optChain($in);
            $r = vpsctl($s, array_merge(['app-upload', $app, $rel], $chain !== '' ? [$chain] : []), 300, (string) file_get_contents($f));
            if ($r['ok']) {
                @unlink($f);
            }
            out($r['ok'] ? ['ok' => true, 'out' => 'Đã tải lên ' . $r['files'] . ' file (' . round($r['bytes'] / 1048576, 1) . ' MB)']
                : ['ok' => false, 'out' => $r['error'] ?? 'lỗi']);

        case 'deploy-hold':
            // đầu chuỗi deploy: giữ app cho chuỗi này (vpsctl từ chối nếu chuỗi/job khác đang chạy trên app)
            $s = needServer((string) ($in['id'] ?? ''));
            $chain = optChain($in);
            $chain !== '' || fail('thiếu token chuỗi deploy');
            $r = vpsctl($s, ['deploy-hold', needApp((string) ($in['app'] ?? '')), $chain], 30);
            out($r['ok'] ? ['ok' => true] : ['ok' => false, 'out' => $r['error'] ?? 'lỗi']);

        case 'deploy-release':
            // chuỗi dừng giữa chừng (build/upload lỗi...): nhả dấu để app deploy lại được ngay
            $s = needServer((string) ($in['id'] ?? ''));
            $chain = optChain($in);
            $chain !== '' || fail('thiếu token chuỗi deploy');
            $r = vpsctl($s, ['deploy-release', needApp((string) ($in['app'] ?? '')), $chain], 30);
            out($r['ok'] ? ['ok' => true, 'released' => $r['released']] : ['ok' => false, 'out' => $r['error'] ?? 'lỗi']);

        case 'alert-config':
            $s = needServer((string) ($in['id'] ?? ''));
            if (!is_array($in['config'] ?? null)) {
                fail('thiếu cấu hình');
            }
            $r = vpsctl($s, ['alert-config'], 20, json_encode($in['config'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
            out(['ok' => $r['ok'], 'out' => $r['ok'] ? $r['out'] : ($r['error'] ?? 'lỗi')]);

        case 'ci-enable':
            // bật push-to-deploy: key mới (thay key cũ nếu có), đặt secrets bằng gh hoặc trả về để chép tay
            $s = needServer((string) ($in['id'] ?? ''));
            out(ciEnable($s, needApp((string) ($in['app'] ?? '')), !empty($in['gh'])));

        case 'ci-disable':
            $s = needServer((string) ($in['id'] ?? ''));
            $r = vpsctl($s, ['ci-key', needApp((string) ($in['app'] ?? '')), 'off'], 30);
            out(['ok' => $r['ok'], 'out' => $r['ok'] ? 'Đã gỡ key GitHub Actions khỏi VPS (secrets trên GitHub giờ vô dụng, xóa khi tiện)' : ($r['error'] ?? 'lỗi')]);

        case 'alert-test':
            $s = needServer((string) ($in['id'] ?? ''));
            $r = vpsctl($s, ['alert-test'], 30);
            out(['ok' => $r['ok'], 'out' => $r['ok'] ? $r['out'] : ($r['error'] ?? 'lỗi')]);

        case 'backup-sync':
            $s = needServer((string) ($in['id'] ?? ''));
            $r = vpsctl($s, ['backups'], 30);
            if (!$r['ok']) {
                out(['ok' => false, 'out' => $r['error'] ?? 'lỗi']);
            }
            @set_time_limit(900);
            $x = backupSync($s, $r);
            out(['ok' => !$x['errors'], 'got' => $x['got'],
                 'out' => ($x['got'] ? 'Đã kéo ' . count($x['got']) . ' bản backup về máy' : 'Máy đã có đủ bản backup')
                    . ($x['errors'] ? "\nLỗi: " . implode('; ', $x['errors']) : '')]);

        case 'backup-push':
            // đưa một bản backup ở máy lên VPS (để restore, vd. sang VPS mới)
            $s = needServer((string) ($in['id'] ?? ''));
            $app = needApp((string) ($in['app'] ?? ''));
            $f = (string) ($in['file'] ?? '');
            if (!preg_match(RE_BAKFILE, $f, $m) || $m[1] !== $app) {
                fail('tên file backup không hợp lệ');
            }
            $path = localBakDir($s['id'], $app) . "/$f";
            if (!is_file($path) || filesize($path) > 512 << 20) {
                fail('không có file ở máy (hoặc lớn hơn 512MB)');
            }
            $r = vpsctl($s, ['backup-put', $app, $f, hash_file('sha256', $path)], 600, (string) file_get_contents($path));
            out(['ok' => $r['ok'], 'out' => $r['ok'] ? $r['out'] : ($r['error'] ?? 'lỗi')]);

        case 'hostkey-forget':
            $s = needServer((string) ($in['id'] ?? ''));
            sshClose($s);
            hostKeyForget($s);
            out(['ok' => true, 'out' => 'Đã quên host key của ' . $s['host'] . '. Lần kết nối tới sẽ nhận key mới.']);

        default:
            fail('lệnh không hợp lệ', 400);
    }
}
?><!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="token" content="<?= htmlspecialchars(portalToken(), ENT_QUOTES) ?>">
<title>VPS Portal</title>
<script>/* áp màu đã chọn trước khi vẽ trang, tránh nháy */document.documentElement.dataset.theme = localStorage.getItem('dp.theme') || 'auto';</script>
<link rel="preload" as="font" type="font/woff2" crossorigin href="assets/fonts/Inter-latin.woff2">
<link rel="stylesheet" href="assets/vendor/uPlot.min.css">
<link rel="stylesheet" href="assets/app.css?v=<?= (int) @filemtime(__DIR__ . '/assets/app.css') ?>">
<?php foreach (glob(__DIR__ . '/assets/css/*.css') ?: [] as $pageCss) : ?>
<link rel="stylesheet" href="assets/css/<?= htmlspecialchars(basename($pageCss), ENT_QUOTES) ?>?v=<?= (int) @filemtime($pageCss) ?>">
<?php endforeach; ?>
</head>
<body>
<?php /* Sprite biểu tượng: icon(name) trong assets/js/icons.js tham chiếu <use href="#i-name">. Thêm tên ở cả hai nơi. */ ?>
<svg class="sprite" aria-hidden="true" focusable="false">
  <symbol id="i-check-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></symbol>
  <symbol id="i-x-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/></symbol>
  <symbol id="i-triangle-alert" viewBox="0 0 24 24"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/></symbol>
  <symbol id="i-pause-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/></symbol>
  <symbol id="i-minus-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></symbol>
  <symbol id="i-dashed-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/></symbol>
  <symbol id="i-info-circle" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></symbol>
  <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
  <symbol id="i-refresh" viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6L20 8"/><path d="M20 3v5h-5"/></symbol>
  <symbol id="i-chevron-down" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
  <symbol id="i-chevron-right" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></symbol>
  <symbol id="i-grid" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></symbol>
  <symbol id="i-servers" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></symbol>
  <symbol id="i-bell" viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></symbol>
  <symbol id="i-list" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h10"/></symbol>
  <symbol id="i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/></symbol>
  <symbol id="i-git-branch" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-6 3-11 5.5"/></symbol>
  <symbol id="i-activity" viewBox="0 0 24 24"><path d="M3 12h4l3 7 4-14 3 7h4"/></symbol>
  <symbol id="i-chip" viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/></symbol>
  <symbol id="i-box" viewBox="0 0 24 24"><path d="M21 8 12 3 3 8l9 5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></symbol>
  <symbol id="i-download" viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></symbol>
  <symbol id="i-shield-check" viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-4"/></symbol>
  <symbol id="i-terminal" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/></symbol>
  <symbol id="i-lock" viewBox="0 0 24 24"><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></symbol>
  <symbol id="i-key" viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3"/></symbol>
  <symbol id="i-copy" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></symbol>
  <symbol id="i-external-link" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></symbol>
  <symbol id="i-upload" viewBox="0 0 24 24"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 20h16"/></symbol>
  <symbol id="i-menu" viewBox="0 0 24 24"><path d="M3 6h18M3 12h18M3 18h18"/></symbol>
  <symbol id="i-more-horizontal" viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/></symbol>
</svg>
<a class="skip" href="#main">Bỏ qua menu</a>
<aside class="sidebar" id="sidebar" aria-label="Điều hướng">
  <div class="side-head">
    <div class="brand"><span class="logo" aria-hidden="true">VP</span>
      <span class="brand-t"><span class="brand-name">VPS Portal</span><span class="brand-host mono"><?= htmlspecialchars(PORTAL_HOST) ?></span></span></div>
    <button type="button" class="menubtn" id="menubtn" aria-expanded="false" aria-controls="side-menu"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-menu"></use></svg><span>Menu</span></button>
  </div>
  <button type="button" class="palette-btn" id="palette-open" title="Tìm hoặc chạy lệnh" aria-haspopup="dialog"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-search"></use></svg><span class="palette-t">Tìm nhanh</span><kbd>Ctrl K</kbd></button>
  <div class="side-menu" id="side-menu">
  <div class="navgroup">Toàn bộ</div>
  <nav id="nav-global" aria-label="Toàn bộ">
    <a data-page="overview" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-grid"></use></svg><span class="nav-label">Tổng quan</span></a>
    <a data-page="servers" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-servers"></use></svg><span class="nav-label">Máy chủ</span><span class="count-n" id="nav-servers-n"></span></a>
    <a data-page="alerts" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-bell"></use></svg><span class="nav-label">Cảnh báo</span><span class="count" id="nav-alerts" hidden></span></a>
    <a data-page="jobs" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-list"></use></svg><span class="nav-label">Job</span></a>
  </nav>
  <div id="srv-group">
  <div class="navgroup">Server đang chọn</div>
  <details class="menu srv-switch" id="srv-switch">
    <summary id="srv-switch-btn"></summary>
    <div class="menu-pop" id="srv-switch-pop"></div>
  </details>
  <nav id="nav-server" aria-label="Server đang chọn">
    <a data-page="apps" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-globe"></use></svg><span class="nav-label">Website &amp; app</span></a>
    <a data-page="git" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-git-branch"></use></svg><span class="nav-label">Git &amp; deploy</span></a>
    <a data-page="monitor" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-activity"></use></svg><span class="nav-label">Giám sát</span></a>
    <a data-page="services" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-chip"></use></svg><span class="nav-label">Dịch vụ</span></a>
    <a data-page="install" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-box"></use></svg><span class="nav-label">Cài phần mềm</span></a>
    <a data-page="backup" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-download"></use></svg><span class="nav-label">Backup</span></a>
    <a data-page="security" href="#"><svg class="i" aria-hidden="true" focusable="false"><use href="#i-shield-check"></use></svg><span class="nav-label">Bảo mật &amp; kiểm kê</span></a>
  </nav>
  </div>
  <div class="side-foot muted small">SSH bằng user <span class="mono"><?= htmlspecialchars(PANEL_USER) ?></span>, chỉ được chạy <span class="mono">sudo -n vpsctl</span>.</div>
  </div><!-- #side-menu -->
</aside>
<div class="content" id="main" tabindex="-1">
<header>
  <div class="top">
    <div class="titles">
      <h1 id="page-title">VPS Portal</h1>
      <p class="page-desc" id="page-desc"></p>
    </div>
    <div id="page-actions">
      <span id="stamp" class="muted small" aria-live="polite"></span>
      <label class="check small"><input type="checkbox" id="auto" checked> <span>Tự làm mới</span></label>
      <button type="button" class="sm" id="reload">Làm mới</button>
      <span id="page-primary"></span>
    </div>
  </div>
</header>

<main id="tab-server">
  <div class="banner" id="srv-banner" hidden></div>
  <div class="contents" data-pane="overview">
    <section class="ov-cards" id="ov-cards" aria-label="Server"></section>
    <section class="card wide attn-card" id="c-attn"><h2>Cần chú ý</h2><div class="muted">đang kiểm tra…</div></section>
    <section class="card" id="c-ov-apps"><h2>App</h2><div class="muted">đang tải…</div></section>
    <section class="card" id="c-ov-jobs"><h2>Việc gần đây</h2><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="app" hidden>
    <section class="card wide ap-head" id="ap-head"><div class="muted">đang tải…</div></section>
    <div class="contents" id="ap-body"></div>
  </div>
  <div class="contents" data-pane="apps" hidden>
    <section class="card wide" id="c-apps"><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="monitor" hidden>
    <section class="card wide" aria-label="Chỉ số chính"><div class="kpis" id="kpis"></div></section>
    <section class="card wide" id="m-charts" aria-label="Biểu đồ"></section>
    <section class="card wide" id="m-services"><div class="muted">đang tải…</div></section>
    <section class="card wide" id="m-apps1h"><div class="muted">đang tải…</div></section>
    <section class="card wide" id="m-rules"><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="alerts" hidden>
    <section class="card wide" id="c-alerts-all"><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="services" hidden>
    <section class="card wide" id="c-services"><h2>Dịch vụ</h2><div class="muted">đang tải…</div></section>
    <section class="card wide" id="c-ports"><h2>Cổng đang mở</h2><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="backup" hidden>
    <section class="card wide" id="c-backup"><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="install" hidden>
    <section class="card" id="c-i-php"></section>
    <section class="card" id="c-i-db"></section>
    <section class="card" id="c-i-runtime"></section>
    <section class="card" id="c-i-system"></section>
  </div>
  <div class="contents" data-pane="security" hidden>
    <section class="card wide" id="c-security"><h2>Tình trạng bảo mật</h2><div class="muted">đang tải…</div></section>
    <section class="card wide" id="c-audit"><h2>Kiểm tra bất thường</h2><div class="muted">đang tải…</div></section>
    <section class="card wide" id="c-left"><h2>Còn sót sau khi chuyển</h2><div class="muted">đang tải…</div></section>
    <section class="card wide" id="c-inv"><div class="muted">đang tải…</div></section>
  </div>
  <div class="contents" data-pane="servers" hidden>
    <section class="card wide" id="c-path"></section>
    <section class="card wide" id="c-servers"></section>
    <section class="card wide" id="c-conn"></section>
    <section class="card wide" id="c-allow"><div class="muted">đang tải…</div></section>
    <section class="card wide" id="c-calls"><div class="muted">đang tải…</div></section>
    <section class="card wide" id="c-setup"></section>
    <section class="card">
      <h2>Thêm server vào dashboard</h2>
      <form id="srvForm" class="newform" autocomplete="off">
        <label class="fld"><span>Tên hiển thị</span><input type="text" name="name" placeholder="lab-2gb" maxlength="60" required></label>
        <label class="fld"><span>Host (IP hoặc tên miền)</span><input type="text" name="host" placeholder="103.x.x.x" required></label>
        <label class="fld"><span>Cổng SSH</span><input type="number" name="port" value="22" min="1" max="65535" required></label>
        <label class="fld"><span>User SSH</span><input type="text" name="user" value="<?= PANEL_USER ?>" required pattern="[a-z_][a-z0-9_\-]{0,31}"></label>
        <div class="actions form-end"><button class="primary" type="submit">Lưu &amp; kết nối thử</button></div>
      </form>
    </section>
  </div>
  <div class="contents" data-pane="jobs" hidden>
    <section class="card wide" id="c-jobs-all"><div class="muted">đang tải…</div></section>
  </div>
</main>

<dialog id="con" aria-labelledby="con-title">
  <div class="head"><b id="con-title"></b><button type="button" class="sm" id="con-close">Đóng</button></div>
  <div id="con-extra"></div>
  <pre class="log" id="con-out"></pre>
  <div class="muted mt-8" id="con-status"></div>
</dialog>
<dialog id="dlg"></dialog>

</div><!-- .content -->

<script type="module" src="assets/js/app.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/app.js') ?>"></script>
</body>
</html>
