<?php
declare(strict_types=1);

/* Dev Portal: giám sát site (giai đoạn 3).
 *  - request / 5xx / thời gian xử lý theo site, đọc tăng dần /var/log/nginx/devportal.log
 *  - health check HTTPS từng site (song song, curl_multi)
 *  - queue worker / Horizon / schedule đang chạy (quét /proc)
 *  - failed_jobs, số dòng ERROR mới trong storage/logs của Laravel
 *  - hạn chứng chỉ mkcert
 */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const NGINX_DP_LOG   = '/var/log/nginx/devportal.log';
const HEALTH_UA      = 'DevPortal-Health/1.0';
const READ_CAP       = 16 * 1024 * 1024;   // đọc tối đa mỗi lượt (byte), phần dư để lượt sau
const RE_LARAVEL_ERR = '/^\[\d{4}-\d\d-\d\d[^\]]*\]\s+[\w.-]+\.(ERROR|CRITICAL|ALERT|EMERGENCY):/';

/** Tên site hợp lệ cho tên số liệu. */
function metricSafe(string $s): string
{
    return substr((string) preg_replace('/[^a-z0-9_@-]/', '_', strtolower($s)), 0, 64);
}

/** Danh sách thư mục site: tên => đường dẫn. */
function siteDirs(): array
{
    $base = sitesBase();
    $r = [];
    foreach (is_dir($base) ? (scandir($base) ?: []) : [] as $n) {
        if ($n[0] !== '.' && is_dir("$base/$n") && preg_match(RE_SITE_ANY, $n)) {
            $r[$n] = "$base/$n";
        }
        if (count($r) >= 100) {
            break;
        }
    }
    return $r;
}

/**
 * Tên cần health check: site trong thư mục Laravel (wildcard *.SITE_TLD) + mọi domain *.SITE_TLD
 * khai báo cụ thể trong nginx (trừ portal). Tên = domain bỏ đuôi .SITE_TLD.
 */
function healthTargets(): array
{
    $names = array_keys(siteDirs());
    if (function_exists('nginxServers')) {
        foreach (nginxServers() as $s) {
            foreach ($s['names'] as $n) {
                $n = strtolower($n);
                if (str_ends_with($n, '.' . SITE_TLD) && $n !== 'portal.' . SITE_TLD && preg_match('/^[a-z0-9][a-z0-9-]{0,62}\.' . SITE_TLD . '$/', $n)) {
                    $names[] = substr($n, 0, -strlen(SITE_TLD) - 1);
                }
            }
        }
    }
    return array_values(array_unique($names));
}

/** Đọc vài khóa trong .env của site. */
function siteEnv(string $dir, array $keys): array
{
    $r = array_fill_keys($keys, null);
    $txt = (string) @file_get_contents("$dir/.env");
    foreach ($keys as $k) {
        if (preg_match('/^' . preg_quote($k, '/') . '=(.*)$/m', $txt, $m)) {
            $r[$k] = trim($m[1], " \t\r\"'");
        }
    }
    return $r;
}

/**
 * Đọc phần mới của một file log từ vị trí đã nhớ.
 * Xử lý logrotate: nếu inode đổi, đọc nốt file cũ (.1) rồi đọc file mới từ đầu.
 * Lần đầu (chưa có trạng thái) chỉ ghi nhớ cuối file, không đếm lịch sử cũ.
 * @return array{0: array{ino:int,pos:int}|null, 1: string} [trạng thái mới, nội dung mới]
 */
function tailNew(string $path, ?array $state): array
{
    clearstatcache(true, $path);
    $st = @stat($path);
    if ($st === false) {
        return [$state, ''];
    }
    $ino = (int) $st['ino'];
    $size = (int) $st['size'];
    if (!is_array($state) || !isset($state['ino'], $state['pos'])) {
        return [['ino' => $ino, 'pos' => $size], ''];
    }
    $buf = '';
    $pos = (int) $state['pos'];
    if ((int) $state['ino'] !== $ino || $size < $pos) {
        $old = $path . '.1';
        $os = @stat($old);
        if ($os !== false && (int) $os['ino'] === (int) $state['ino'] && $os['size'] > $pos) {
            $buf .= readRange($old, $pos, (int) $os['size'] - $pos);
        }
        $pos = 0;
    }
    $len = min($size - $pos, READ_CAP);
    if ($len > 0) {
        $chunk = readRange($path, $pos, $len);
        // chỉ lấy đến dòng trọn vẹn cuối cùng, phần dở dang để lượt sau
        $cut = strrpos($chunk, "\n");
        $chunk = $cut === false ? '' : substr($chunk, 0, $cut + 1);
        $buf .= $chunk;
        $pos += strlen($chunk);
    }
    return [['ino' => $ino, 'pos' => $pos], $buf];
}

function readRange(string $path, int $off, int $len): string
{
    $fh = @fopen($path, 'rb');
    if ($fh === false) {
        return '';
    }
    fseek($fh, $off);
    $s = (string) stream_get_contents($fh, $len);
    fclose($fh);
    return $s;
}

/**
 * Đếm request theo host từ các dòng log devportal: "$msec $host $status $request_time".
 * @return array<string, array{req:int, s5xx:int, rt_sum:float}>
 */
function nginxCount(string $text): array
{
    $r = [];
    foreach (explode("\n", $text) as $l) {
        $p = explode(' ', trim($l));
        if (count($p) < 4 || !ctype_digit($p[2])) {
            continue;
        }
        $host = strtolower($p[1]);
        $site = str_ends_with($host, '.' . SITE_TLD) ? substr($host, 0, -strlen(SITE_TLD) - 1) : $host;
        $site = metricSafe($site === '' ? '_' : $site);
        if (!isset($r[$site]) && count($r) >= 40) {
            $site = '_khac';
        }
        $r[$site] ??= ['req' => 0, 's5xx' => 0, 'rt_sum' => 0.0];
        $r[$site]['req']++;
        if ($p[2][0] === '5') {
            $r[$site]['s5xx']++;
        }
        $r[$site]['rt_sum'] += (float) $p[3];
    }
    return $r;
}

/**
 * Health check HTTPS song song cho các site (không qua DNS: --resolve về 127.0.0.1).
 * @return array<string, array{code:int, ms:?float, error:?string}>
 */
function siteHealth(array $names, int $timeout = 8): array
{
    $r = [];
    if (!function_exists('curl_multi_init') || $names === []) {
        return $r;
    }
    $mh = curl_multi_init();
    $hs = [];
    foreach ($names as $n) {
        $host = $n . '.' . SITE_TLD;
        $ch = curl_init("https://$host/");
        curl_setopt_array($ch, [
            CURLOPT_RESOLVE        => ["$host:443:127.0.0.1"],
            CURLOPT_NOBODY         => false,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => false,
            CURLOPT_SSL_VERIFYHOST => 0,
            CURLOPT_TIMEOUT        => $timeout,
            CURLOPT_CONNECTTIMEOUT => 3,
            CURLOPT_USERAGENT      => HEALTH_UA,
            CURLOPT_RANGE          => '0-0',   // không cần tải cả trang
        ]);
        curl_multi_add_handle($mh, $ch);
        $hs[$n] = $ch;
    }
    do {
        $st = curl_multi_exec($mh, $running);
        if ($running) {
            curl_multi_select($mh, 0.5);
        }
    } while ($running && $st === CURLM_OK);
    foreach ($hs as $n => $ch) {
        $code = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        $r[$n] = [
            'code'  => $code,
            'ms'    => $code > 0 ? round((float) curl_getinfo($ch, CURLINFO_TOTAL_TIME) * 1000, 1) : null,
            'error' => $code > 0 ? null : ($err !== '' ? $err : 'không phản hồi'),
        ];
        curl_multi_remove_handle($mh, $ch);
        curl_close($ch);
    }
    curl_multi_close($mh);
    return $r;
}

/**
 * Tiến trình artisan chạy nền (queue:work, queue:listen, horizon, schedule:work, reverb, octane) theo site.
 * @return array<string, list<array{pid:int, kind:string, since:int}>>
 */
function artisanWorkers(): array
{
    $dirs = siteDirs();
    $real = [];
    foreach ($dirs as $n => $d) {
        $real[(string) realpath($d)] = $n;
    }
    $boot = (int) (time() - (float) explode(' ', (string) @file_get_contents('/proc/uptime'))[0]);
    $hz = 100;
    $r = [];
    foreach (glob('/proc/[0-9]*', GLOB_ONLYDIR) ?: [] as $p) {
        $cmd = (string) @file_get_contents("$p/cmdline");
        if ($cmd === '' || strpos($cmd, 'artisan') === false) {
            continue;
        }
        $args = explode("\0", rtrim($cmd, "\0"));
        $i = array_search('artisan', array_map('basename', $args), true);
        if ($i === false || !isset($args[$i + 1])) {
            continue;
        }
        $sub = $args[$i + 1];
        if (!preg_match('/^(queue:work|queue:listen|horizon|schedule:work|reverb:start|octane:start|pulse:check)$/', $sub)) {
            continue;
        }
        // bỏ tiến trình con do queue:listen / horizon sinh ra (cha cũng là artisan)
        $stat = (string) @file_get_contents("$p/stat");
        $f = explode(' ', (string) substr($stat, (int) strrpos($stat, ')') + 2));
        $ppid = (int) ($f[1] ?? 0);
        $pcmd = (string) @file_get_contents("/proc/$ppid/cmdline");
        if ($sub !== 'horizon' && str_contains($pcmd, 'artisan') && preg_match('/artisan\0(queue:listen|horizon)/', $pcmd)) {
            continue;
        }
        $cwd = (string) @readlink("$p/cwd");
        $site = null;
        foreach ($real as $path => $n) {
            if ($path !== '' && ($cwd === $path || str_starts_with($cwd, $path . '/'))) {
                $site = $n;
                break;
            }
        }
        if ($site === null) {
            continue;
        }
        $r[$site][] = ['pid' => (int) basename($p), 'kind' => $sub, 'since' => $boot + intdiv((int) ($f[19] ?? 0), $hz)];
    }
    return $r;
}

/** Số job lỗi trong bảng failed_jobs của site (chỉ khi DB là MySQL). null = không áp dụng / không đọc được. */
function siteFailedJobs(string $dir): ?int
{
    $e = siteEnv($dir, ['DB_CONNECTION', 'DB_DATABASE']);
    if (($e['DB_CONNECTION'] ?? '') !== 'mysql' || !preg_match(RE_DB, (string) $e['DB_DATABASE'])) {
        return null;
    }
    try {
        $pdo = pdo();
        $st = $pdo->prepare('SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = ? AND table_name = ?');
        $st->execute([$e['DB_DATABASE'], 'failed_jobs']);
        if ((int) $st->fetchColumn() === 0) {
            return null;
        }
        return (int) $pdo->query('SELECT COUNT(*) FROM `' . $e['DB_DATABASE'] . '`.`failed_jobs`')->fetchColumn();
    } catch (Throwable $e) {
        return null;
    }
}

/**
 * Đếm dòng ERROR/CRITICAL/ALERT/EMERGENCY mới trong storage/logs/*.log của site.
 * Chỉ xem các file sửa trong 2 ngày gần đây. $state: file => {ino,pos}.
 * @return array{0: array, 1: int}
 */
function laravelNewErrors(string $dir, array $state): array
{
    $count = 0;
    $new = [];
    foreach (glob("$dir/storage/logs/*.log") ?: [] as $f) {
        if ((int) @filemtime($f) < time() - 2 * 86400) {
            continue;
        }
        $key = basename($f);
        [$st, $txt] = tailNew($f, $state[$key] ?? null);
        if ($st !== null) {
            $new[$key] = $st;
        }
        if ($txt !== '') {
            foreach (explode("\n", $txt) as $l) {
                if (preg_match(RE_LARAVEL_ERR, $l)) {
                    $count++;
                }
            }
        }
    }
    return [$new, $count];
}

/** Hạn chứng chỉ mkcert (~/.certs/CERT_NAME.pem). */
function certInfo(): array
{
    global $HOME;
    $f = "$HOME/.certs/" . CERT_NAME . '.pem';
    if (!is_readable($f) || !function_exists('openssl_x509_parse')) {
        return ['ok' => false, 'path' => $f];
    }
    $c = @openssl_x509_parse((string) file_get_contents($f));
    if (!is_array($c)) {
        return ['ok' => false, 'path' => $f];
    }
    $to = (int) ($c['validTo_time_t'] ?? 0);
    return ['ok' => true, 'path' => $f, 'expires' => $to, 'days' => intdiv($to - time(), 86400)];
}

/**
 * Tổng hợp cho tab Site và Tổng quan: health mới nhất + tổng trong 1 giờ.
 * Đọc từ SQLite (collector ghi), cộng với worker đang chạy (đọc /proc ngay lúc gọi).
 */
function siteStats(): array
{
    $dirs = siteDirs();
    $names = healthTargets();
    $since = time() - 3600;
    $workers = artisanWorkers();
    $items = [];
    $sum = storeSums(['site.req.*', 'site.5xx.*', 'site.err.*'], $since);
    foreach ($names as $n) {
        $k = metricSafe($n);
        $lat = storeLatest(["site.code.$k", "site.ms.$k"], 120 + 60 * cfg('health_every'));
        $failed = storeLatest(["site.failed.$k"], 900)["site.failed.$k"];
        $items[] = [
            'name'    => $n,
            'code'    => $lat["site.code.$k"] !== null ? (int) $lat["site.code.$k"] : null,
            'ms'      => $lat["site.ms.$k"],
            'req'     => (int) ($sum["site.req.$k"] ?? 0),
            's5xx'    => (int) ($sum["site.5xx.$k"] ?? 0),
            'errors'  => (int) ($sum["site.err.$k"] ?? 0),
            'failed'  => $failed !== null ? (int) $failed : null,
            'workers' => $workers[$n] ?? [],
            'queue'   => isset($dirs[$n]) ? siteEnv($dirs[$n], ['QUEUE_CONNECTION'])['QUEUE_CONNECTION'] : null,
            'laravel' => isset($dirs[$n]),
        ];
    }
    return [
        'items'     => $items,
        'nginx_log' => is_readable(NGINX_DP_LOG),
        'cert'      => certInfo(),
        'time'      => time(),
    ];
}
