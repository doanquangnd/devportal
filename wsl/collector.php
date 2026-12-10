<?php
declare(strict_types=1);

/* =====================================================================
 *  Dev Portal collector: đo số liệu và ghi vào ~/.devportal/metrics.sqlite.
 *  Chạy mỗi phút bằng systemd timer (devportal-collector.timer).
 *  Chạy tay:  php collector.php -v      (in số liệu vừa đo)
 *  Mỗi phép đo độc lập: phép nào lỗi chỉ bị bỏ qua, không làm hỏng cả lượt.
 * ===================================================================== */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('DEVPORTAL', 1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/probes.php';
require __DIR__ . '/lib/store.php';
require __DIR__ . '/lib/sitemon.php';
require __DIR__ . '/lib/alerts.php';
require __DIR__ . '/lib/nginx.php';
require __DIR__ . '/lib/projects.php';
require __DIR__ . '/lib/procs.php';
require __DIR__ . '/lib/dbtools.php';

$verbose = in_array('-v', $argv, true);

/* Không cho 2 lượt chạy chồng nhau */
$lockFile = dirname(storePath()) . '/collector.lock';
@mkdir(dirname($lockFile), 0700, true);
$lock = fopen($lockFile, 'c');
if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
    fwrite(STDERR, "collector: lượt trước chưa xong, bỏ qua\n");
    exit(0);
}

$t0 = microtime(true);
$now = time();
$ts = intdiv($now, 60) * 60;
$v = [];
$ctx = ['services' => [], 'sites' => [], 'nginx_ok' => false];  // ngữ cảnh cho luật cảnh báo
$errors = [];

/** Chạy một phép đo; lỗi thì ghi lại và bỏ qua. */
$probe = static function (string $name, callable $fn) use (&$errors): void {
    try {
        $fn();
    } catch (Throwable $e) {
        $errors[] = "$name: " . $e->getMessage();
    }
};

/* CPU %: chênh lệch bộ đếm so với lượt trước */
$probe('cpu', static function () use (&$v): void {
    $cur = cpuTimes();
    $prev = kvGet('cpu');
    if ($cur !== null) {
        if (is_array($prev) && $cur[0] > $prev[0]) {
            $dt = $cur[0] - $prev[0];
            $v['cpu.pct'] = max(0.0, min(100.0, 100 * (1 - ($cur[1] - $prev[1]) / $dt)));
        }
        kvSet('cpu', $cur);
    }
    $load = explode(' ', (string) @file_get_contents('/proc/loadavg'));
    $v['load.1'] = (float) ($load[0] ?? 0);
});

/* RAM, swap */
$probe('mem', static function () use (&$v, &$ctx): void {
    $m = memInfo();
    $total = $m['MemTotal'] ?? 0;
    $v['mem.total'] = $total;
    $v['mem.used'] = max(0, $total - ($m['MemAvailable'] ?? 0));
    $v['mem.cache'] = ($m['Buffers'] ?? 0) + ($m['Cached'] ?? 0) + ($m['SReclaimable'] ?? 0) - ($m['Shmem'] ?? 0);
    $v['swap.used'] = max(0, ($m['SwapTotal'] ?? 0) - ($m['SwapFree'] ?? 0));
    $ctx['swap_total'] = $m['SwapTotal'] ?? 0;
});

/* RAM nhìn từ Windows (VmmemWSL): đo 5 phút/lần, các phút giữa dùng lại số đo gần nhất */
$probe('win', static function () use (&$v, $now): void {
    if (!cfg('win_mem')) {
        return;
    }
    $last = kvGet('win.mem');
    if (!is_array($last) || $last['ts'] < $now - 290) {
        $w = winMem();
        $last = $w !== null ? $w + ['ts' => $now] : (is_array($last) ? $last : null);
        kvSet('win.mem', $last);
    }
    if (is_array($last) && $last['ts'] >= $now - 600) {
        $v['win.vmmem'] = $last['vmmem'];
        $v['win.total'] = $last['total'];
        $v['win.used'] = max(0, $last['total'] - $last['free']);
    }
});

/* Ổ đĩa trong WSL */
$probe('disk', static function () use (&$v): void {
    $d = diskInfo('/');
    $v['disk.total'] = $d['used'] + $d['avail'];
    $v['disk.used'] = $d['used'];
});

/* ext4.vhdx trên Windows (đường dẫn được nhớ, tìm lại tối đa mỗi giờ nếu mất) */
$probe('vhdx', static function () use (&$v, $now): void {
    $fixed = cfg('vhdx_path');                      // đặt trong Cài đặt thì dùng luôn, không tự tìm
    $path = $fixed !== '' ? $fixed : kvGet('vhdx.path');
    $st = is_string($path) ? vhdxStat($path) : null;
    if ($st === null && $fixed === '' && (int) kvGet('vhdx.search', 0) < $now - 3600) {
        kvSet('vhdx.search', $now);
        $path = vhdxFind();
        kvSet('vhdx.path', $path);
        $st = $path !== null ? vhdxStat($path) : null;
    }
    if ($st !== null) {
        [$v['vhdx.size'], $v['vhdx.alloc']] = $st;
    }
});

/* Dịch vụ: đang chạy hay không, RAM */
$probe('services', static function () use (&$v, &$ctx): void {
    $ctx['services'] = services();
    foreach ($ctx['services'] as $s) {
        if (!$s['installed']) {
            continue;
        }
        $v['svc.up.' . $s['unit']] = $s['state'] === 'active' ? 1 : 0;
        if ($s['memory'] !== null) {
            $v['svc.mem.' . $s['unit']] = $s['memory'];
        }
    }
});

/* MySQL: kết nối, truy vấn/giây (từ bộ đếm Questions) */
$probe('mysql', static function () use (&$v, $now): void {
    $st = mysqlStatus();
    $v['mysql.up'] = $st === null ? 0 : 1;
    if ($st === null) {
        return;
    }
    $v['mysql.conn'] = $st['Threads_connected'] ?? 0;
    $prev = kvGet('mysql');
    $q = $st['Questions'] ?? 0;
    if (is_array($prev) && $q >= $prev['q'] && $now > $prev['t']) {
        $v['mysql.qps'] = ($q - $prev['q']) / ($now - $prev['t']);
    }
    kvSet('mysql', ['q' => $q, 't' => $now]);
});

/* Redis: chỉ đo khi dịch vụ đang chạy */
$probe('redis', static function () use (&$v): void {
    if (($v['svc.up.redis-server'] ?? 0) !== 1) {
        return;
    }
    $r = redisInfo();
    if ($r['ok']) {
        $v['redis.mem'] = $r['memory'];
        $v['redis.ops'] = $r['ops'];
    }
});

/* nginx: request, 5xx, thời gian xử lý trung bình theo site (đọc phần log mới) */
$probe('nginx', static function () use (&$v, &$ctx): void {
    if (!is_readable(NGINX_DP_LOG)) {
        return;
    }
    $ctx['nginx_ok'] = kvGet('nginx.log') !== null;
    [$state, $txt] = tailNew(NGINX_DP_LOG, kvGet('nginx.log'));
    $first = kvGet('nginx.log') === null;
    kvSet('nginx.log', $state);
    if ($first) {
        return; // lượt đầu chỉ đánh dấu cuối file
    }
    $tot = 0;
    $tot5 = 0;
    foreach (nginxCount($txt) as $site => $c) {
        $v["site.req.$site"] = $c['req'];
        $v["site.5xx.$site"] = $c['s5xx'];
        $v["site.rt.$site"] = round($c['rt_sum'] / $c['req'] * 1000, 1);
        $tot += $c['req'];
        $tot5 += $c['s5xx'];
    }
    $v['nginx.req'] = $tot;
    $v['nginx.5xx'] = $tot5;
});

/* Site: health check, lỗi mới trong log Laravel, failed_jobs (5 phút/lần), số worker */
$probe('sites', static function () use (&$v, &$ctx, $ts): void {
    $dirs = siteDirs();
    foreach ($dirs as $n => $d) {
        $e = siteEnv($d, ['QUEUE_CONNECTION', 'DB_CONNECTION']);
        $ctx['sites'][$n] = ['queue' => $e['QUEUE_CONNECTION'], 'failed_mysql' => $e['DB_CONNECTION'] === 'mysql'];
    }
    $ctx['cert'] = certInfo();
    $health = intdiv($ts, 60) % cfg('health_every') === 0 ? siteHealth(healthTargets()) : [];
    foreach (healthTargets() as $n) {
        $ctx['sites'][$n] ??= ['queue' => null, 'failed_mysql' => false];   // domain không phải Laravel
    }
    foreach ($health as $n => $h) {
        $k = metricSafe($n);
        $v["site.code.$k"] = $h['code'];
        if ($h['ms'] !== null) {
            $v["site.ms.$k"] = $h['ms'];
        }
    }
    $logState = kvGet('laravel.logs', []);
    $newState = [];
    foreach ($dirs as $n => $d) {
        $k = metricSafe($n);
        $had = isset($logState[$n]);
        [$newState[$n], $cnt] = laravelNewErrors($d, is_array($logState[$n] ?? null) ? $logState[$n] : []);
        if ($had) {
            $v["site.err.$k"] = $cnt;
        }
        if (intdiv($ts, 60) % 5 === 0 && ($f = siteFailedJobs($d)) !== null) {
            $v["site.failed.$k"] = $f;
        }
    }
    kvSet('laravel.logs', $newState);
    $workers = artisanWorkers();
    foreach ($dirs as $n => $d) {
        $v['site.workers.' . metricSafe($n)] = count($workers[$n] ?? []);
    }
});

try {
    storeWrite($ts, $v);
} catch (Throwable $e) {
    fwrite(STDERR, 'collector: không ghi được ' . storePath() . ': ' . $e->getMessage() . "\n");
    exit(1);
}

/* Tự sao lưu database theo lịch (Cài đặt → backup_dbs, backup_hour) */
$probe('backup', static function () use ($now, &$errors): void {
    if (($job = autoBackupMaybe($now)) !== null) {
        $errors[] = "backup: đã chạy job $job";
    }
});

/* Cảnh báo: chạy sau khi đã ghi số liệu; lỗi ở đây không làm mất số liệu */
$events = [];
try {
    $events = alertsRun($v, $ctx, $ts);
} catch (Throwable $e) {
    $errors[] = 'alerts: ' . $e->getMessage();
}

if ($verbose) {
    foreach ($events as $e) {
        printf("[%s] %s: %s\n", $e['type'] === 'open' ? 'MỞ' : 'ĐÓNG', $e['sev'], $e['title']);
    }
    ksort($v);
    foreach ($v as $k => $x) {
        printf("%-28s %s\n", $k, is_float($x) ? round($x, 2) : $x);
    }
    printf("(%d số liệu, %.0f ms)\n", count($v), (microtime(true) - $t0) * 1000);
}
foreach ($errors as $e) {
    fwrite(STDERR, "collector: $e\n");
}
exit(0);
