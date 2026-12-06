<?php
declare(strict_types=1);

/* Dev Portal: công cụ cho từng ứng dụng Laravel (cả phần Laravel trong monorepo):
 * lệnh artisan theo danh sách cho phép, sửa .env (có sao lưu + chống ghi đè), log Laravel lọc theo mức. */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

/** mã => [argv sau "php artisan", nhãn, mức xác nhận: '' | 'confirm' | 'danger'] */
const ARTISAN_CMDS = [
    'about'            => [['about'], 'Thông tin ứng dụng', ''],
    'migrate:status'   => [['migrate:status'], 'Trạng thái migration', ''],
    'migrate'          => [['migrate'], 'Chạy migration', 'confirm'],
    'migrate:rollback' => [['migrate:rollback'], 'Rollback migration gần nhất', 'confirm'],
    'db:seed'          => [['db:seed'], 'Chạy seeder', 'confirm'],
    'migrate:fresh'    => [['migrate:fresh', '--seed'], 'XÓA mọi bảng, migrate lại + seed', 'danger'],
    'optimize:clear'   => [['optimize:clear'], 'Xóa mọi cache (config, route, view, event)', ''],
    'optimize'         => [['optimize'], 'Cache config + route', ''],
    'config:clear'     => [['config:clear'], 'Xóa cache config', ''],
    'cache:clear'      => [['cache:clear'], 'Xóa cache ứng dụng', ''],
    'route:clear'      => [['route:clear'], 'Xóa cache route', ''],
    'view:clear'       => [['view:clear'], 'Xóa view đã biên dịch', ''],
    'route:list'       => [['route:list', '--except-vendor'], 'Danh sách route', ''],
    'schedule:list'    => [['schedule:list'], 'Lịch chạy (scheduler)', ''],
    'queue:restart'    => [['queue:restart'], 'Báo worker khởi động lại', ''],
    'queue:failed'     => [['queue:failed'], 'Job lỗi', ''],
    'queue:retry'      => [['queue:retry', 'all'], 'Chạy lại mọi job lỗi', 'confirm'],
    'queue:flush'      => [['queue:flush'], 'Xóa mọi job lỗi', 'confirm'],
    'storage:link'     => [['storage:link'], 'Tạo symlink public/storage', ''],
    'key:generate'     => [['key:generate'], 'Tạo APP_KEY mới (mất dữ liệu đã mã hóa)', 'danger'],
];
const ENV_MAX = 65536;
const LARAVEL_LEVELS = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];

/** Mọi ứng dụng Laravel: dự án Laravel + phần con có artisan của monorepo. */
function laravelApps(): array
{
    $map = phpMapEntries()['sites'];
    $r = [];
    foreach (projects()['items'] as $p) {
        $cands = is_file($p['path'] . '/artisan') ? [[$p['path'], '']] : [];
        if ($p['type'] === 'mono') {
            foreach (scandir($p['path']) ?: [] as $c) {
                if ($c[0] !== '.' && is_file($p['path'] . "/$c/artisan") && !is_link($p['path'] . "/$c")) {
                    $cands[] = [$p['path'] . "/$c", $c];
                }
            }
        }
        foreach ($cands as [$dir, $sub]) {
            $ver = $map[basename($dir)] ?? $map[$p['name']] ?? null;
            $r[] = [
                'id'     => $dir,
                'name'   => $p['name'] . ($sub !== '' ? "/$sub" : ''),
                'group'  => $p['group'],
                'path'   => $dir,
                'php'    => $ver,
                'env'    => is_file("$dir/.env"),
                'domains' => array_keys($p['domains']),
            ];
        }
    }
    return $r;
}

function laravelApp(string $id): ?array
{
    foreach (laravelApps() as $a) {
        if ($a['id'] === $id) {
            return $a;
        }
    }
    return null;
}

/** PHP CLI đúng phiên bản của site (nếu site được gán PHP riêng và bản đó có cài). */
function laravelPhp(array $app): string
{
    if ($app['php'] && preg_match(RE_VER, (string) $app['php']) && is_file('/usr/bin/php' . $app['php'])) {
        return '/usr/bin/php' . $app['php'];
    }
    return 'php';
}

/** Lệnh shell cho một lệnh artisan đã cho phép. */
function artisanScript(array $app, string $cmd): ?string
{
    if (!isset(ARTISAN_CMDS[$cmd])) {
        return null;
    }
    $argv = array_merge([laravelPhp($app), 'artisan'], ARTISAN_CMDS[$cmd][0], ['--no-interaction', '--no-ansi']);
    return 'cd ' . escapeshellarg($app['path']) . "\necho '\$ php artisan " . implode(' ', ARTISAN_CMDS[$cmd][0]) . "'\n"
        . implode(' ', array_map('escapeshellarg', $argv));
}

/* ---------- .env ---------- */
function envRead(array $app): array
{
    $f = $app['path'] . '/.env';
    $ex = is_file($app['path'] . '/.env.example');
    if (!is_file($f)) {
        return ['ok' => true, 'exists' => false, 'example' => $ex, 'content' => '', 'mtime' => 0];
    }
    if (is_link($f) || filesize($f) > ENV_MAX) {
        return ['ok' => false, 'error' => '.env là symlink hoặc quá lớn'];
    }
    return ['ok' => true, 'exists' => true, 'example' => $ex, 'content' => (string) file_get_contents($f),
            'mtime' => (int) filemtime($f), 'backup' => is_file($f . '.devportal.bak') ? (int) filemtime($f . '.devportal.bak') : null];
}

function envSave(array $app, string $content, int $mtime): array
{
    $f = $app['path'] . '/.env';
    if (strlen($content) > ENV_MAX || str_contains($content, "\0")) {
        return ['ok' => false, 'out' => 'nội dung quá lớn hoặc không hợp lệ'];
    }
    if (is_link($f)) {
        return ['ok' => false, 'out' => '.env là symlink'];
    }
    clearstatcache();
    if (is_file($f) && (int) filemtime($f) !== $mtime) {
        return ['ok' => false, 'out' => '.env đã bị sửa ở nơi khác sau khi bạn mở. Tải lại rồi sửa lại.'];
    }
    $content = str_replace("\r\n", "\n", $content);
    if ($content !== '' && !str_ends_with($content, "\n")) {
        $content .= "\n";
    }
    if (is_file($f)) {
        @copy($f, $f . '.devportal.bak');
        @chmod($f . '.devportal.bak', 0600);
    }
    $perm = is_file($f) ? (fileperms($f) & 0777) : 0640;
    $tmp = $f . '.devportal.tmp';
    if (file_put_contents($tmp, $content) === false || !chmod($tmp, $perm) || !rename($tmp, $f)) {
        @unlink($tmp);
        return ['ok' => false, 'out' => 'không ghi được .env (kiểm tra quyền thư mục)'];
    }
    clearstatcache();
    // config đã cache thì .env mới không có tác dụng
    $cached = is_file($app['path'] . '/bootstrap/cache/config.php');
    return ['ok' => true, 'mtime' => (int) filemtime($f),
            'out' => 'Đã lưu .env (bản cũ: .env.devportal.bak).' . ($cached ? ' Config đang được cache: chạy config:clear để áp dụng.' : '')];
}

/* ---------- Log Laravel ---------- */
function laravelLogFiles(array $app): array
{
    $r = [];
    foreach (glob($app['path'] . '/storage/logs/*.log') ?: [] as $f) {
        if (is_file($f) && !is_link($f)) {
            $r[] = ['name' => basename($f), 'size' => (int) filesize($f), 'mtime' => (int) filemtime($f)];
        }
    }
    usort($r, static fn ($a, $b) => $b['mtime'] <=> $a['mtime']);
    return $r;
}

/** Tách log Laravel thành từng mục (mới nhất trước), lọc theo mức và từ khóa. */
function laravelLogParse(string $txt, string $level = '', string $q = '', int $limit = 200): array
{
    $parts = preg_split('/^(?=\[\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d[^\]]*\] [\w-]+\.[A-Z]+: )/m', $txt) ?: [];
    $items = [];
    $counts = [];
    foreach ($parts as $p) {
        if (!preg_match('/^\[([^\]]+)\] ([\w-]+)\.([A-Z]+): (.*)$/s', $p, $m)) {
            continue;
        }
        $lv = strtolower($m[3]);
        $counts[$lv] = ($counts[$lv] ?? 0) + 1;
        if ($level !== '' && $lv !== $level) {
            continue;
        }
        if ($q !== '' && stripos($m[4], $q) === false) {
            continue;
        }
        $body = rtrim($m[4]);
        $nl = strpos($body, "\n");
        $items[] = [
            'time'   => $m[1],
            'env'    => $m[2],
            'level'  => $lv,
            'msg'    => mb_strimwidth($nl === false ? $body : substr($body, 0, $nl), 0, 600, '…'),
            'detail' => $nl === false ? '' : mb_strimwidth(substr($body, $nl + 1), 0, 12000, "\n…"),
        ];
    }
    $items = array_reverse($items);
    return ['items' => array_slice($items, 0, $limit), 'matched' => count($items), 'counts' => $counts];
}

function laravelLog(array $app, string $file, string $level, string $q): array
{
    $files = laravelLogFiles($app);
    if ($file === '' && $files) {
        $file = $files[0]['name'];
    }
    if (!in_array($file, array_column($files, 'name'), true)) {
        return ['ok' => true, 'files' => $files, 'file' => null, 'items' => [], 'counts' => [], 'matched' => 0];
    }
    $path = $app['path'] . '/storage/logs/' . $file;
    $size = (int) filesize($path);
    $cap = 3 * 1024 * 1024;              // chỉ đọc 3MB cuối file
    $fh = fopen($path, 'rb');
    if ($size > $cap) {
        fseek($fh, -$cap, SEEK_END);
    }
    $txt = mb_scrub((string) stream_get_contents($fh), 'UTF-8');
    fclose($fh);
    $level = in_array($level, LARAVEL_LEVELS, true) ? $level : '';
    return ['ok' => true, 'files' => $files, 'file' => $file, 'truncated' => $size > $cap]
        + laravelLogParse($txt, $level, mb_substr($q, 0, 100));
}
