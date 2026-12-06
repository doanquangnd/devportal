<?php
declare(strict_types=1);

/* Dev Portal: các hàm đo số liệu (chỉ đọc). Dùng chung cho web và collector. */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

/* ---------- Dịch vụ ---------- */
function serviceDefs(): array
{
    $defs = [
        'nginx' => ['label' => 'nginx', 'role' => 'Web server', 'bin' => 'nginx', 'args' => '-v'],
    ];
    $dirs = glob('/etc/php/*/fpm', GLOB_ONLYDIR) ?: [];
    sort($dirs, SORT_NATURAL);
    foreach ($dirs as $d) {
        $v = basename(dirname($d));
        $defs["php$v-fpm"] = ['label' => "PHP-FPM $v", 'role' => 'PHP', 'bin' => "php-fpm$v", 'args' => '-v'];
    }
    $defs['mysql'] = ['label' => 'MySQL', 'role' => 'Cơ sở dữ liệu', 'bin' => 'mysqld', 'args' => '--version'];
    $defs['redis-server'] = ['label' => 'Redis', 'role' => 'Cache / queue', 'bin' => 'redis-server', 'args' => '--version'];
    return $defs;
}

function services(): array
{
    $list = [];
    foreach (serviceDefs() as $unit => $def) {
        $out = sh('systemctl show ' . escapeshellarg($unit)
            . ' -p LoadState -p ActiveState -p SubState -p UnitFileState -p MemoryCurrent -p MainPID');
        $p = kv($out);
        $mem = $p['MemoryCurrent'] ?? '';
        $mem = (ctype_digit($mem) && strlen($mem) < 16) ? (int) $mem : null;
        $list[] = [
            'unit'      => $unit,
            'label'     => $def['label'],
            'role'      => $def['role'],
            'installed' => ($p['LoadState'] ?? '') !== 'not-found',
            'state'     => $p['ActiveState'] ?? 'unknown',
            'sub'       => $p['SubState'] ?? '',
            'enabled'   => $p['UnitFileState'] ?? '',
            'memory'    => $mem,
            'pid'       => (int) ($p['MainPID'] ?? 0),
        ];
    }
    return $list;
}

function serviceVersions(): array
{
    $v = [];
    foreach (serviceDefs() as $unit => $def) {
        $v[$unit] = toolver($def['bin'], $def['args']);
    }
    return $v;
}

/* ---------- Hệ thống ---------- */
function systemInfo(): array
{
    $mem = [];
    foreach (file('/proc/meminfo') ?: [] as $l) {
        if (preg_match('/^(\w+):\s+(\d+)/', $l, $m)) {
            $mem[$m[1]] = (int) $m[2] * 1024;
        }
    }
    $total = $mem['MemTotal'] ?? 0;
    $avail = $mem['MemAvailable'] ?? 0;
    $load = explode(' ', (string) @file_get_contents('/proc/loadavg'));
    $up = (int) explode(' ', (string) @file_get_contents('/proc/uptime'))[0];
    $cpu = preg_match_all('/^processor\s*:/m', (string) @file_get_contents('/proc/cpuinfo'));
    $os = '';
    if (preg_match('/^PRETTY_NAME="?([^"\n]+)"?/m', (string) @file_get_contents('/etc/os-release'), $m)) {
        $os = $m[1];
    }
    $procs = [];
    foreach (array_slice(explode("\n", sh('ps -eo pid,rss,comm --sort=-rss --no-headers')), 0, 8) as $l) {
        if (preg_match('/^\s*(\d+)\s+(\d+)\s+(.+)$/', $l, $m)) {
            $procs[] = ['pid' => (int) $m[1], 'rss' => (int) $m[2] * 1024, 'name' => trim($m[3])];
        }
    }
    return [
        'mem_total'  => $total,
        'mem_used'   => max(0, $total - $avail),
        'swap_total' => $mem['SwapTotal'] ?? 0,
        'swap_used'  => max(0, ($mem['SwapTotal'] ?? 0) - ($mem['SwapFree'] ?? 0)),
        // như df: dung lượng dùng được = đã dùng + còn trống (không tính phần dành cho root)
        'disk_total' => ($disk = diskInfo())['used'] + $disk['avail'],
        'disk_free'  => $disk['avail'],
        'load'       => [(float) ($load[0] ?? 0), (float) ($load[1] ?? 0), (float) ($load[2] ?? 0)],
        'uptime'     => $up,
        'cpus'       => (int) $cpu,
        'os'         => $os,
        'kernel'     => php_uname('r'),
        'hostname'   => php_uname('n'),
        'user'       => get_current_user(),
        'top'        => $procs,
    ];
}

function ports(): array
{
    $listen = [];
    foreach (explode("\n", sh('ss -ltnH')) as $l) {
        $c = preg_split('/\s+/', trim($l));
        if (!is_array($c) || count($c) < 4) {
            continue;
        }
        $addr = $c[3];
        $pos = strrpos($addr, ':');
        if ($pos === false) {
            continue;
        }
        $listen[(int) substr($addr, $pos + 1)][] = substr($addr, 0, $pos);
    }
    $r = [];
    foreach (WATCH_PORTS as $port => $name) {
        $hosts = array_values(array_unique($listen[$port] ?? []));
        $exposed = (bool) array_intersect($hosts, ['0.0.0.0', '*', '[::]']);
        $r[] = ['port' => $port, 'name' => $name, 'listening' => $hosts !== [], 'bind' => $hosts, 'exposed' => $exposed];
    }
    return $r;
}

/* ---------- MySQL ---------- */
function pdo(): PDO
{
    return new PDO(
        'mysql:host=' . MYSQL_HOST . ';port=' . MYSQL_PORT . ';charset=utf8mb4',
        MYSQL_USER,
        MYSQL_PASS,
        [PDO::ATTR_TIMEOUT => 3, PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
    );
}

function mysqlInfo(): array
{
    if (!extension_loaded('pdo_mysql')) {
        return ['ok' => false, 'error' => 'PHP thiếu extension pdo_mysql'];
    }
    try {
        $pdo = pdo();
        $ver = (string) $pdo->query('SELECT VERSION()')->fetchColumn();
        $maxConn = (int) $pdo->query('SELECT @@max_connections')->fetchColumn();
        $st = [];
        $q = "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Questions','Slow_queries')";
        foreach ($pdo->query($q) as $row) {
            $st[$row['Variable_name']] = (int) $row['Value'];
        }
        try {
            $pdo->exec('SET SESSION information_schema_stats_expiry = 0');
        } catch (Throwable $e) {
            // MySQL cũ không có biến này
        }
        $sql = "SELECT s.schema_name AS name,
                       COALESCE(ROUND(SUM(t.data_length + t.index_length) / 1048576, 1), 0) AS mb,
                       COUNT(t.table_name) AS tables_count
                FROM information_schema.schemata s
                LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name
                WHERE s.schema_name NOT IN ('information_schema','performance_schema','mysql','sys')
                GROUP BY s.schema_name
                ORDER BY mb DESC, name";
        return [
            'ok'          => true,
            'version'     => $ver,
            'uptime'      => $st['Uptime'] ?? 0,
            'connections' => $st['Threads_connected'] ?? 0,
            'max_conn'    => $maxConn,
            'queries'     => $st['Questions'] ?? 0,
            'slow'        => $st['Slow_queries'] ?? 0,
            'databases'   => $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC),
        ];
    } catch (Throwable $e) {
        return ['ok' => false, 'error' => $e->getMessage()];
    }
}

function createDb(string $name): ?string
{
    if (!preg_match(RE_DB, $name)) {
        return 'Tên database chỉ gồm chữ, số và dấu _';
    }
    try {
        pdo()->exec('CREATE DATABASE `' . $name . '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
        return null;
    } catch (Throwable $e) {
        return $e->getMessage();
    }
}

/* ---------- Redis ---------- */
function redisInfo(): array
{
    if (binpath('redis-cli') === null) {
        return ['ok' => false, 'error' => 'không tìm thấy redis-cli (apt install redis-tools)'];
    }
    $out = sh('redis-cli -h ' . escapeshellarg(REDIS_HOST) . ' -p ' . REDIS_PORT . ' info');
    if (strpos($out, 'redis_version:') === false) {
        return ['ok' => false, 'error' => strtok($out, "\n") ?: 'không kết nối được'];
    }
    $i = kv($out, ':');
    $keys = 0;
    foreach ($i as $k => $v) {
        if (preg_match('/^db\d+$/', $k) && preg_match('/keys=(\d+)/', $v, $m)) {
            $keys += (int) $m[1];
        }
    }
    return [
        'ok'       => true,
        'version'  => $i['redis_version'] ?? '',
        'role'     => $i['role'] ?? '',
        'uptime'   => (int) ($i['uptime_in_seconds'] ?? 0),
        'clients'  => (int) ($i['connected_clients'] ?? 0),
        'memory'   => (int) ($i['used_memory'] ?? 0),
        'maxmem'   => (int) ($i['maxmemory'] ?? 0),
        'ops'      => (int) ($i['instantaneous_ops_per_sec'] ?? 0),
        'commands' => (int) ($i['total_commands_processed'] ?? 0),
        'keys'     => $keys,
    ];
}

/* ---------- PHP, Node, công cụ ---------- */
function phpMapEntries(): array
{
    $r = ['default' => null, 'sites' => []];
    foreach (@file('/etc/devportal/php-map.entries') ?: [] as $l) {
        $p = preg_split('/\s+/', trim($l));
        if (!is_array($p)) {
            continue;
        }
        if (($p[0] ?? '') === 'default' && isset($p[1])) {
            $r['default'] = $p[1];
        } elseif (($p[0] ?? '') === 'site' && isset($p[2])) {
            $r['sites'][$p[1]] = $p[2];
        }
    }
    return $r;
}

function phpRuntimes(): array
{
    $real = realpath('/usr/bin/php') ?: '';
    $defaultBin = $real !== '' ? basename($real) : '';
    $fpm = [];
    foreach (services() as $s) {
        $fpm[$s['unit']] = $s['state'];
    }
    $versions = [];
    $bins = glob('/usr/bin/php[0-9]*.[0-9]*') ?: [];
    sort($bins, SORT_NATURAL);
    foreach ($bins as $b) {
        $name = basename($b);
        $short = substr($name, 3);
        if (!preg_match(RE_VER, $short)) {
            continue;
        }
        $mods = [];
        foreach (explode("\n", sh(escapeshellarg($b) . ' -m')) as $l) {
            $l = strtolower(trim($l));
            if ($l !== '' && $l[0] !== '[') {
                $mods[$l] = true;
            }
        }
        $ext = [];
        foreach (PHP_EXT as $pkg => $mod) {
            $ext[] = ['name' => $pkg, 'on' => isset($mods[$mod])];
        }
        $ini = [];
        $iniTxt = (string) @file_get_contents("/etc/php/$short/fpm/php.ini");
        foreach (PHP_INI_KEYS as $k) {
            $ini[$k] = preg_match('/^' . preg_quote($k, '/') . '\s*=\s*(\S+)/m', $iniTxt, $m) ? $m[1] : null;
        }
        $versions[] = [
            'version' => $short,
            'full'    => toolver($name, '-r ' . escapeshellarg('echo PHP_VERSION;')),
            'default' => $name === $defaultBin,
            'fpm'     => $fpm["php$short-fpm"] ?? null,
            'ext'     => $ext,
            'ini'     => $ini,
        ];
    }
    return ['versions' => $versions, 'installable' => PHP_VERSIONS, 'ini_keys' => PHP_INI_KEYS];
}

function nodeInfo(): array
{
    $fnm = binpath('fnm');
    if ($fnm === null) {
        return ['fnm' => false, 'versions' => []];
    }
    $v = [];
    foreach (explode("\n", sh(escapeshellarg($fnm) . ' list')) as $l) {
        if (preg_match('/v(\d+\.\d+\.\d+)/', $l, $m)) {
            $v[] = ['version' => $m[1], 'default' => stripos($l, 'default') !== false];
        }
    }
    return ['fnm' => true, 'versions' => $v];
}

function tools(): array
{
    $defs = [
        ['Composer', 'composer', '--version'],
        ['Node.js', 'node', '-v'],
        ['npm', 'npm', '-v'],
        ['pnpm', 'pnpm', '-v'],
        ['fnm', 'fnm', '--version'],
        ['Git', 'git', '--version'],
        ['mkcert', 'mkcert', '-version'],
        ['redis-cli', 'redis-cli', '--version'],
    ];
    $r = [];
    foreach ($defs as [$label, $bin, $args]) {
        $p = binpath($bin);
        $r[] = ['name' => $label, 'version' => $p ? toolver($bin, $args) : null, 'path' => $p];
    }
    return $r;
}

function sites(): array
{
    global $HOME;
    $base = sitesBase();
    if (!is_dir($base)) {
        return ['base' => $base, 'items' => []];
    }
    $map = phpMapEntries();
    $uid = function_exists('posix_geteuid') ? posix_geteuid() : null;
    $items = [];
    foreach (scandir($base) ?: [] as $n) {
        $dir = $base . '/' . $n;
        if ($n[0] === '.' || !is_dir($dir)) {
            continue;
        }
        $branch = null;
        if (is_dir($dir . '/.git')) {
            $b = sh('git -C ' . escapeshellarg($dir) . ' rev-parse --abbrev-ref HEAD', 2);
            $branch = (strpos($b, 'fatal') === false && $b !== '') ? $b : '?';
        }
        $laravel = null;
        $lock = $dir . '/composer.lock';
        if (is_file($lock) && preg_match('/"name":\s*"laravel\/framework",\s*"version":\s*"v?([^"]+)"/', (string) file_get_contents($lock), $m)) {
            $laravel = $m[1];
        }
        $env = ['APP_ENV' => null, 'APP_DEBUG' => null];
        if (is_file($dir . '/.env')) {
            $txt = (string) file_get_contents($dir . '/.env');
            foreach ($env as $k => $_) {
                if (preg_match('/^' . $k . '=(.*)$/m', $txt, $m)) {
                    $env[$k] = trim($m[1], " \t\r\"'");
                }
            }
        }
        $ownerIssue = false;
        if ($uid !== null) {
            foreach ([$dir, $dir . '/vendor', $dir . '/storage', $dir . '/bootstrap/cache'] as $p) {
                if (file_exists($p) && fileowner($p) !== $uid) {
                    $ownerIssue = true;
                    break;
                }
            }
        }
        $items[] = [
            'name'        => $n,
            'url'         => 'https://' . $n . '.' . SITE_TLD,
            'public'      => is_file($dir . '/public/index.php'),
            'vendor'      => is_dir($dir . '/vendor'),
            'branch'      => $branch,
            'laravel'     => $laravel,
            'env'         => $env['APP_ENV'],
            'debug'       => $env['APP_DEBUG'],
            'owner_issue' => $ownerIssue,
            'php'         => $map['sites'][$n] ?? null,
            'has_log'     => is_dir($dir . '/storage/logs'),
        ];
        if (count($items) >= 100) {
            break;
        }
    }
    return ['base' => $base, 'items' => $items, 'default_php' => $map['default']];
}

function updates(): array
{
    $out = sh('apt list --upgradable', 25);
    $items = [];
    foreach (explode("\n", $out) as $l) {
        if (preg_match('#^([^/\s]+)/\S+\s+(\S+)\s+\S+\s+\[upgradable from:\s*([^\]]+)\]#', $l, $m)) {
            $items[] = ['name' => $m[1], 'new' => $m[2], 'old' => trim($m[3])];
        }
    }
    return ['count' => count($items), 'items' => $items, 'time' => time()];
}

/* ---------- Log ---------- */
function tailFile(string $path, int $lines): string
{
    if (!is_file($path) || !is_readable($path)) {
        return '(chưa có file log)';
    }
    $size = (int) filesize($path);
    $fh = fopen($path, 'rb');
    if ($size > 262144) {
        fseek($fh, -262144, SEEK_END);
    }
    $txt = (string) stream_get_contents($fh);
    fclose($fh);
    $all = explode("\n", rtrim($txt));
    return implode("\n", array_slice($all, -$lines));
}

function logSources(): array
{
    $s = ['nginx-error' => 'nginx: error.log', 'nginx-access' => 'nginx: access.log', 'mysql-error' => 'MySQL: error', 'redis' => 'Redis'];
    foreach (glob('/etc/php/*/fpm', GLOB_ONLYDIR) ?: [] as $d) {
        $v = basename(dirname($d));
        $s["php$v-fpm"] = "PHP-FPM $v";
    }
    return $s;
}

function readLog(string $src, int $lines): array
{
    $lines = max(10, min(500, $lines));
    if (strncmp($src, 'site:', 5) === 0) {
        $name = substr($src, 5);
        if (!preg_match(RE_SITE_ANY, $name) || !is_dir(sitesBase() . '/' . $name)) {
            return ['ok' => false, 'error' => 'site không tồn tại'];
        }
        $dir = sitesBase() . '/' . $name . '/storage/logs';
        $files = glob($dir . '/*.log') ?: [];
        usort($files, static fn ($a, $b) => filemtime($b) <=> filemtime($a));
        return ['ok' => true, 'text' => $files ? basename($files[0]) . "\n" . str_repeat('─', 40) . "\n" . tailFile($files[0], $lines) : '(chưa có log Laravel)'];
    }
    if (!array_key_exists($src, logSources())) {
        return ['ok' => false, 'error' => 'nguồn log không hợp lệ'];
    }
    $r = devctl(['log', $src, (string) $lines], 20);
    return ['ok' => $r['ok'], 'text' => $r['out'], 'error' => $r['ok'] ? null : $r['out']];
}

/* ---------- Số liệu nhẹ cho collector ---------- */

/** Bộ đếm CPU tích lũy từ /proc/stat: [tổng, rảnh (idle + iowait)]. */
function cpuTimes(): ?array
{
    $line = strtok((string) @file_get_contents('/proc/stat'), "\n");
    if (!is_string($line) || !preg_match('/^cpu\s+(.+)$/', $line, $m)) {
        return null;
    }
    $f = array_map('intval', preg_split('/\s+/', trim($m[1])) ?: []);
    // user nice system idle iowait irq softirq steal (guest đã nằm trong user)
    $total = array_sum(array_slice($f, 0, 8));
    return [$total, ($f[3] ?? 0) + ($f[4] ?? 0)];
}

/** /proc/meminfo (byte). */
function memInfo(): array
{
    $mem = [];
    foreach (file('/proc/meminfo') ?: [] as $l) {
        if (preg_match('/^(\w+):\s+(\d+)/', $l, $m)) {
            $mem[$m[1]] = (int) $m[2] * 1024;
        }
    }
    return $mem;
}

/** Ổ / theo df (byte): total, used, avail. */
function diskInfo(string $path = '/'): array
{
    $out = sh('df -B1 --output=size,used,avail -- ' . escapeshellarg($path), 5);
    if (preg_match('/(\d+)\s+(\d+)\s+(\d+)\s*$/', $out, $m)) {
        return ['total' => (int) $m[1], 'used' => (int) $m[2], 'avail' => (int) $m[3]];
    }
    $total = (int) @disk_total_space($path);
    $avail = (int) @disk_free_space($path);
    return ['total' => $total, 'used' => $total - $avail, 'avail' => $avail];
}

/** Trạng thái MySQL rút gọn (không quét information_schema). */
function mysqlStatus(): ?array
{
    if (!extension_loaded('pdo_mysql')) {
        return null;
    }
    try {
        $st = [];
        $q = "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Questions','Slow_queries')";
        foreach (pdo()->query($q) as $row) {
            $st[$row['Variable_name']] = (int) $row['Value'];
        }
        return $st;
    } catch (Throwable $e) {
        return null;
    }
}

/** Tìm file ext4.vhdx của distro trên ổ Windows (/mnt/c). */
function vhdxFind(): ?string
{
    if (cfg('vhdx_path') !== '') {
        return cfg('vhdx_path');
    }
    $out = sh("sh -c 'ls -1d /mnt/c/WSL/*/ext4.vhdx /mnt/c/Users/*/AppData/Local/wsl/*/ext4.vhdx"
        . " /mnt/c/Users/*/AppData/Local/Packages/CanonicalGroupLimited*/LocalState/ext4.vhdx 2>/dev/null'", 8);
    $all = array_values(array_filter(explode("\n", $out), static fn ($l) => str_ends_with($l, 'ext4.vhdx')));
    if ($all === []) {
        return null;
    }
    // nhiều distro: ưu tiên đường dẫn chứa tên distro
    $distro = (string) (getenv('WSL_DISTRO_NAME') ?: '');
    foreach ($all as $p) {
        if ($distro !== '' && stripos($p, $distro) !== false) {
            return $p;
        }
    }
    return $all[0];
}

/** Kích thước của VHDX: [logic, thực chiếm trên ổ] (byte), qua stat có timeout. */
function vhdxStat(string $path): ?array
{
    $out = sh('stat -c ' . escapeshellarg('%s %b %B') . ' -- ' . escapeshellarg($path), 5);
    if (!preg_match('/^(\d+) (\d+) (\d+)$/', $out, $m)) {
        return null;
    }
    return [(int) $m[1], (int) $m[2] * (int) $m[3]];
}

/**
 * RAM nhìn từ Windows: working set của tiến trình VmmemWSL (con số Task Manager hiện)
 * và RAM trống của Windows. Gọi powershell.exe (~0.8s) nên collector chỉ đo 5 phút/lần.
 */
function winMem(): ?array
{
    $ps = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
    if (!is_file($ps)) {
        return null;
    }
    $cmd = '$p=Get-Process vmmemWSL,vmmem -EA SilentlyContinue|Measure-Object WorkingSet64 -Sum;'
        . '$o=Get-CimInstance Win32_OperatingSystem;"$([int64]$p.Sum) $($o.TotalVisibleMemorySize) $($o.FreePhysicalMemory)"';
    $out = sh(escapeshellarg($ps) . ' -NoProfile -NonInteractive -Command ' . escapeshellarg($cmd), 20);
    if (!preg_match('/(\d+) (\d+) (\d+)/', $out, $m)) {
        return null;
    }
    return ['vmmem' => (int) $m[1], 'total' => (int) $m[2] * 1024, 'free' => (int) $m[3] * 1024];
}
