<?php
declare(strict_types=1);

/* =====================================================================
 *  DEV PORTAL (bản điều khiển) - quản lý môi trường dev trong WSL2
 *  - Xem: hệ thống, dịch vụ, cổng, MySQL, Redis, PHP, Node, site.
 *  - Làm: start/stop dịch vụ, tạo/xóa site, database, PHP (cài, mặc định,
 *    php.ini, extension, PHP theo từng site), Node, log, cập nhật apt.
 *  Thao tác cần root đi qua /usr/local/bin/devctl (danh sách lệnh cố định).
 *  Chỉ truy cập được từ localhost; mọi thao tác ghi cần token chống CSRF.
 * ===================================================================== */

/* ---------- CẤU HÌNH (sửa ở đây) ---------- */
const MYSQL_HOST = '127.0.0.1';
const MYSQL_PORT = 3306;
const MYSQL_USER = 'dev';
const MYSQL_PASS = 'dev';
const REDIS_HOST = '127.0.0.1';
const REDIS_PORT = 6379;
const SITES_DIR  = '';      // để trống = ~/workspace/projects/laravel (nên khớp /etc/devportal.conf)
const SITE_TLD   = 'test';
const PORTAL_HOSTS = ['portal.test', 'localhost', '127.0.0.1'];
const WATCH_PORTS = [80 => 'nginx HTTP', 443 => 'nginx HTTPS', 3306 => 'MySQL', 6379 => 'Redis'];
const PHP_VERSIONS = ['7.4', '8.0', '8.1', '8.2', '8.3', '8.4'];
const PHP_INI_KEYS = ['memory_limit', 'upload_max_filesize', 'post_max_size', 'max_execution_time', 'max_input_vars', 'display_errors', 'date.timezone'];
/* tên gói PHP => tên module hiển thị trong `php -m` */
const PHP_EXT = [
    'apcu' => 'apcu', 'bcmath' => 'bcmath', 'bz2' => 'bz2', 'curl' => 'curl', 'gd' => 'gd', 'gmp' => 'gmp',
    'imagick' => 'imagick', 'intl' => 'intl', 'ldap' => 'ldap', 'mbstring' => 'mbstring', 'memcached' => 'memcached',
    'mongodb' => 'mongodb', 'mysql' => 'pdo_mysql', 'opcache' => 'zend opcache', 'pgsql' => 'pgsql', 'readline' => 'readline',
    'redis' => 'redis', 'soap' => 'soap', 'sqlite3' => 'sqlite3', 'xdebug' => 'xdebug', 'xml' => 'xml', 'zip' => 'zip',
];
const RE_SITE_NEW = '/^[a-z0-9][a-z0-9-]{0,40}$/';
const RE_SITE_ANY = '/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/';
const RE_VER      = '/^[78]\.[0-9]$/';
const RE_DB       = '/^[A-Za-z0-9_]{1,64}$/';
const DEVCTL      = '/usr/local/bin/devctl';

/* ---------- Chỉ cho phép từ chính máy này, đúng tên host ---------- */
if (PHP_SAPI !== 'cli') {
    if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
        http_response_code(403);
        exit('Forbidden');
    }
    $hostHeader = strtolower((string) preg_replace('/:\d+$/', '', (string) ($_SERVER['HTTP_HOST'] ?? '')));
    if (!in_array($hostHeader, PORTAL_HOSTS, true)) {
        http_response_code(403);
        exit('Host không hợp lệ (chống DNS rebinding). Hãy mở bằng https://portal.test');
    }
}

/* ---------- Môi trường chạy lệnh ---------- */
$HOME = (string) (getenv('HOME') ?: '');
if ($HOME === '' && function_exists('posix_getpwuid')) {
    $pw = posix_getpwuid(posix_geteuid());
    $HOME = $pw['dir'] ?? '';
}
if ($HOME === '') {
    $HOME = '/home/' . get_current_user();
}
$PATH = implode(':', [
    "$HOME/.local/share/fnm/aliases/default/bin",
    "$HOME/.local/share/fnm",
    "$HOME/.local/share/pnpm",
    "$HOME/.local/bin",
    "$HOME/bin",
    '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin',
]);

/* ---------- Hàm tiện ích ---------- */
function out(array $d, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($d, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function fail(string $msg, int $code = 200): never
{
    out(['ok' => false, 'error' => $msg], $code);
}

function sh(string $cmd, int $timeout = 4): string
{
    global $HOME, $PATH;
    $full = 'env HOME=' . escapeshellarg($HOME) . ' PATH=' . escapeshellarg($PATH)
        . ' LC_ALL=C timeout ' . $timeout . ' ' . $cmd . ' 2>&1';
    return trim((string) shell_exec($full));
}

function binpath(string $bin): ?string
{
    global $PATH;
    foreach (explode(':', $PATH) as $dir) {
        $p = $dir . '/' . $bin;
        if (is_file($p) && is_executable($p)) {
            return $p;
        }
    }
    return null;
}

function toolver(string $bin, string $args = '--version'): ?string
{
    $p = binpath($bin);
    if ($p === null) {
        return null;
    }
    $out = sh(escapeshellarg($p) . ' ' . $args);
    return preg_match('/\d+(?:\.\d+)+/', $out, $m) ? $m[0] : null;
}

function kv(string $text, string $sep = '='): array
{
    $r = [];
    foreach (explode("\n", $text) as $line) {
        $pos = strpos($line, $sep);
        if ($pos !== false) {
            $r[trim(substr($line, 0, $pos))] = trim(substr($line, $pos + strlen($sep)));
        }
    }
    return $r;
}

function sitesBase(): string
{
    global $HOME;
    return SITES_DIR !== '' ? SITES_DIR : $HOME . '/workspace/projects/laravel';
}

function portalToken(): string
{
    global $HOME;
    $dir = "$HOME/.devportal";
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    $f = "$dir/token";
    if (!is_file($f)) {
        file_put_contents($f, bin2hex(random_bytes(24)));
        @chmod($f, 0600);
    }
    return trim((string) file_get_contents($f));
}

/* ---------- Gọi devctl (quyền root, danh sách lệnh cố định) ---------- */
function ctlReady(): bool
{
    static $ok = null;
    if ($ok === null) {
        exec('/usr/bin/sudo -n -l ' . escapeshellarg(DEVCTL) . ' >/dev/null 2>&1', $o, $code);
        $ok = $code === 0 && is_file(DEVCTL);
    }
    return $ok;
}

function devctl(array $args, int $timeout = 120): array
{
    if (!ctlReady()) {
        return ['ok' => false, 'code' => 127, 'out' => 'Chưa cài devctl/sudoers. Chạy: sudo bash install.sh'];
    }
    $cmd = 'timeout ' . $timeout . ' /usr/bin/sudo -n ' . escapeshellarg(DEVCTL) . ' '
        . implode(' ', array_map('escapeshellarg', $args)) . ' 2>&1';
    $lines = [];
    $code = 0;
    exec($cmd, $lines, $code);
    return ['ok' => $code === 0, 'code' => $code, 'out' => trim(implode("\n", $lines))];
}

/* ---------- Tác vụ nền (có log để theo dõi) ---------- */
function userJobsDir(): string
{
    global $HOME;
    $d = "$HOME/.devportal/jobs";
    if (!is_dir($d)) {
        @mkdir($d, 0700, true);
    }
    return $d;
}

function startUserJob(string $title, string $script): string
{
    global $HOME, $PATH;
    $id = 'u-' . bin2hex(random_bytes(6));
    $log = userJobsDir() . "/$id.log";
    file_put_contents($log, "▶ $title\n");
    $inner = "( set -e\n" . $script . "\n)\nrc=\$?\necho \"[exit:\$rc]\"";
    $cmd = 'env HOME=' . escapeshellarg($HOME) . ' PATH=' . escapeshellarg($PATH)
        . ' setsid nohup bash -c ' . escapeshellarg($inner)
        . ' >> ' . escapeshellarg($log) . ' 2>&1 < /dev/null &';
    shell_exec($cmd);
    return $id;
}

/** Chạy lệnh devctl ở chế độ nền (root). Trả về [jobId|null, thông báo lỗi]. */
function startRootJob(array $args): array
{
    $id = 'r-' . bin2hex(random_bytes(6));
    $r = devctl(array_merge(['bg', $id], $args), 30);
    return $r['ok'] ? [$id, ''] : [null, $r['out'] ?: 'không chạy được devctl'];
}

function jobStatus(string $id): array
{
    if (!preg_match('/^[ur]-[a-f0-9]{12}$/', $id)) {
        return ['ok' => false, 'error' => 'job id không hợp lệ'];
    }
    $path = $id[0] === 'u' ? userJobsDir() . "/$id.log" : "/var/lib/devportal/jobs/$id.log";
    if (!is_file($path)) {
        return ['ok' => true, 'log' => '(đang khởi động…)', 'done' => false, 'code' => null];
    }
    $size = (int) filesize($path);
    $fh = fopen($path, 'rb');
    if ($size > 40000) {
        fseek($fh, -40000, SEEK_END);
    }
    $txt = (string) stream_get_contents($fh);
    fclose($fh);
    $done = (bool) preg_match('/\[exit:(\d+)\]\s*$/', $txt, $m);
    return ['ok' => true, 'log' => $txt, 'done' => $done, 'code' => $done ? (int) $m[1] : null];
}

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
        'disk_total' => (int) @disk_total_space('/'),
        'disk_free'  => (int) @disk_free_space('/'),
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

/* ---------- API đọc (GET ?part=...) ---------- */
$part = $_GET['part'] ?? '';
if ($part !== '') {
    switch ($part) {
        case 'live':
            out([
                'time'     => time(),
                'system'   => systemInfo(),
                'services' => services(),
                'ports'    => ports(),
                'mysql'    => mysqlInfo(),
                'redis'    => redisInfo(),
            ]);
        case 'static':
            out([
                'ctl'      => ctlReady(),
                'versions' => serviceVersions(),
                'php'      => phpRuntimes(),
                'node'     => nodeInfo(),
                'tools'    => tools(),
                'sites'    => sites(),
                'logs'     => logSources(),
            ]);
        case 'updates':
            out(updates());
        case 'job':
            out(jobStatus((string) ($_GET['id'] ?? '')));
        case 'log':
            out(readLog((string) ($_GET['src'] ?? ''), (int) ($_GET['n'] ?? 100)));
        default:
            fail('bad request', 400);
    }
}

/* ---------- API ghi (POST ?act=...) ---------- */
function sedEsc(string $s): string
{
    return addcslashes($s, '\\&|/');
}

function handleAct(string $act, array $in): never
{
    global $HOME;
    $str = static fn (string $k): string => trim((string) ($in[$k] ?? ''));

    switch ($act) {
        case 'service':
            $unit = $str('unit');
            $action = $str('action');
            if (!preg_match('/^(nginx|mysql|redis-server|php[78]\.[0-9]-fpm)$/', $unit)) {
                fail('dịch vụ không hợp lệ');
            }
            if (!in_array($action, ['start', 'stop', 'restart', 'reload', 'enable', 'disable'], true)) {
                fail('hành động không hợp lệ');
            }
            // restart/stop php-fpm hoặc nginx sẽ cắt đứt chính request này, nên chạy nền
            if (in_array($action, ['start', 'stop', 'restart'], true) && preg_match('/^(nginx|php)/', $unit)) {
                [$id, $err] = startRootJob(['service', $action, $unit]);
                $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);
            }
            out(devctl(['service', $action, $unit], 60));

        case 'nginx-test':
            out(devctl(['nginx-test'], 30));

        case 'apt':
            $action = $str('action');
            if (!in_array($action, ['update', 'upgrade'], true)) {
                fail('hành động không hợp lệ');
            }
            [$id, $err] = startRootJob(['apt-' . $action]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        /* ----- Site ----- */
        case 'site-create':
            $name = $str('name');
            $type = $str('type');
            if (!preg_match(RE_SITE_NEW, $name)) {
                fail('Tên site: chữ thường, số và dấu "-" (tối đa 41 ký tự), không dùng "_".');
            }
            if (!in_array($type, ['laravel', 'php', 'git'], true)) {
                fail('loại site không hợp lệ');
            }
            $base = sitesBase();
            if (!is_dir($base) && !@mkdir($base, 0755, true)) {
                fail("không tạo được thư mục $base");
            }
            $dir = "$base/$name";
            if (file_exists($dir)) {
                fail('Site đã tồn tại.');
            }
            $dbName = str_replace('-', '_', $name);
            $createDb = !empty($in['create_db']);
            if ($createDb && ($e = createDb($dbName)) !== null) {
                fail('Không tạo được database: ' . $e);
            }
            $ver = $str('php');
            $warn = '';
            if ($ver !== '' && $ver !== 'default') {
                if (!preg_match(RE_VER, $ver)) {
                    fail('phiên bản PHP không hợp lệ');
                }
                $r = devctl(['php-map', 'set', $name, $ver], 60);
                if (!$r['ok']) {
                    $warn = 'Chưa đặt được PHP ' . $ver . ' cho site: ' . $r['out'];
                }
            }
            $hosts = 'Add-Content C:\\Windows\\System32\\drivers\\etc\\hosts "127.0.0.1 ' . $name . '.' . SITE_TLD . '"';

            if ($type === 'php') {
                if (!@mkdir("$dir/public", 0755, true)) {
                    fail('không tạo được thư mục site');
                }
                file_put_contents("$dir/public/index.php", "<?php\necho '" . $name . " OK - PHP ' . PHP_VERSION;\n");
                out(['ok' => true, 'created' => $name, 'hosts' => $hosts, 'warn' => $warn, 'url' => 'https://' . $name . '.' . SITE_TLD]);
            }

            $q = static fn (string $s): string => escapeshellarg($s);
            $script = 'cd ' . $q($base) . "\n";
            if ($type === 'laravel') {
                $script .= 'composer create-project --no-interaction --prefer-dist laravel/laravel ' . $q($name) . "\n";
                $script .= 'cd ' . $q($name) . "\n";
                $script .= 'sed -i ' . $q('s|^APP_URL=.*|APP_URL=https://' . $name . '.' . SITE_TLD . '|') . " .env\n";
                if ($createDb) {
                    $exprs = [
                        '^#? ?DB_CONNECTION=.*' => 'DB_CONNECTION=mysql',
                        '^#? ?DB_HOST=.*'       => 'DB_HOST=' . MYSQL_HOST,
                        '^#? ?DB_PORT=.*'       => 'DB_PORT=' . MYSQL_PORT,
                        '^#? ?DB_DATABASE=.*'   => 'DB_DATABASE=' . $dbName,
                        '^#? ?DB_USERNAME=.*'   => 'DB_USERNAME=' . MYSQL_USER,
                        '^#? ?DB_PASSWORD=.*'   => 'DB_PASSWORD=' . MYSQL_PASS,
                    ];
                    $args = '';
                    foreach ($exprs as $pat => $rep) {
                        $args .= ' -e ' . $q('s|' . $pat . '|' . sedEsc($rep) . '|');
                    }
                    $script .= 'sed -i -E' . $args . " .env\n";
                }
                $title = "Tạo site Laravel $name";
            } else {
                $url = $str('git_url');
                if ($url === '' || $url[0] === '-' || !preg_match('#^(https://|git@)[A-Za-z0-9._~:/@%+=?&\#-]+$#', $url)) {
                    fail('URL git không hợp lệ (dùng https://... hoặc git@host:repo)');
                }
                $script .= 'git clone -- ' . $q($url) . ' ' . $q($name) . "\n";
                $script .= 'cd ' . $q($name) . "\n";
                $script .= "if [ -f composer.json ]; then composer install --no-interaction; fi\n";
                $script .= "if [ ! -f .env ] && [ -f .env.example ]; then cp .env.example .env; fi\n";
                $title = "Clone $name từ git";
            }
            $script .= 'echo "✔ Xong: ' . $name . '"';
            $id = startUserJob($title, $script);
            out(['ok' => true, 'job' => $id, 'hosts' => $hosts, 'warn' => $warn, 'url' => 'https://' . $name . '.' . SITE_TLD]);

        case 'site-trash':
            $name = $str('name');
            $dir = sitesBase() . '/' . $name;
            if (!preg_match(RE_SITE_ANY, $name) || !is_dir($dir) || is_link($dir)) {
                fail('site không hợp lệ');
            }
            $trash = "$HOME/.devportal/trash";
            if (!is_dir($trash)) {
                @mkdir($trash, 0700, true);
            }
            $dest = $trash . '/' . $name . '-' . date('Ymd-His');
            if (!@rename($dir, $dest)) {
                fail('Không chuyển được vào thùng rác (kiểm tra quyền thư mục).');
            }
            devctl(['php-map', 'unset', $name], 60);
            out(['ok' => true, 'out' => "Đã chuyển vào $dest\nKhôi phục bằng cách mv lại. Database (nếu có) vẫn còn, xóa ở tab Database."]);

        case 'site-chown':
            $name = $str('name');
            if (!preg_match(RE_SITE_ANY, $name)) {
                fail('tên site không hợp lệ');
            }
            out(devctl(['chown-site', $name], 300));

        case 'site-php':
            $name = $str('name');
            $ver = $str('version');
            if (!preg_match(RE_SITE_ANY, $name) || !is_dir(sitesBase() . '/' . $name)) {
                fail('site không hợp lệ');
            }
            if ($ver === 'default') {
                out(devctl(['php-map', 'unset', $name], 60));
            }
            if (!preg_match(RE_VER, $ver)) {
                fail('phiên bản PHP không hợp lệ');
            }
            out(devctl(['php-map', 'set', $name, $ver], 60));

        /* ----- Database ----- */
        case 'db-create':
            $e = createDb($str('name'));
            $e === null ? out(['ok' => true, 'out' => 'Đã tạo database ' . $str('name')]) : fail($e);

        case 'db-drop':
            $name = $str('name');
            if (!preg_match(RE_DB, $name) || in_array(strtolower($name), ['mysql', 'sys', 'information_schema', 'performance_schema'], true)) {
                fail('không được xóa database này');
            }
            if ($str('confirm') !== $name) {
                fail('Tên xác nhận không khớp.');
            }
            try {
                pdo()->exec('DROP DATABASE `' . $name . '`');
                out(['ok' => true, 'out' => "Đã xóa database $name"]);
            } catch (Throwable $e) {
                fail($e->getMessage());
            }

        case 'db-backup':
            $name = $str('name');
            if (!preg_match(RE_DB, $name)) {
                fail('tên database không hợp lệ');
            }
            $file = $HOME . '/backup/' . $name . '-' . date('Ymd-His') . '.sql';
            $script = 'mkdir -p ' . escapeshellarg($HOME . '/backup') . "\n"
                . 'MYSQL_PWD=' . escapeshellarg(MYSQL_PASS) . ' mysqldump -h ' . escapeshellarg(MYSQL_HOST)
                . ' -P ' . (int) MYSQL_PORT . ' -u ' . escapeshellarg(MYSQL_USER)
                . ' --single-transaction --routines --triggers ' . escapeshellarg($name)
                . ' > ' . escapeshellarg($file) . "\n"
                . 'echo "✔ Đã lưu: ' . $file . ' ($(du -h ' . escapeshellarg($file) . ' | cut -f1))"';
            out(['ok' => true, 'job' => startUserJob("Sao lưu database $name", $script)]);

        /* ----- PHP ----- */
        case 'php-install':
            $ver = $str('version');
            if (!preg_match(RE_VER, $ver) || !in_array($ver, PHP_VERSIONS, true)) {
                fail('phiên bản PHP không hợp lệ');
            }
            [$id, $err] = startRootJob(['php-install', $ver]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        case 'php-default':
            $ver = $str('version');
            if (!preg_match(RE_VER, $ver)) {
                fail('phiên bản PHP không hợp lệ');
            }
            out(devctl(['php-default', $ver], 90));

        case 'php-ini':
            $ver = $str('version');
            $key = $str('key');
            $val = $str('value');
            if (!preg_match(RE_VER, $ver) || !in_array($key, PHP_INI_KEYS, true) || !preg_match('#^[A-Za-z0-9._/-]{1,32}$#', $val)) {
                fail('giá trị không hợp lệ');
            }
            [$id, $err] = startRootJob(['php-ini', $ver, $key, $val]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        case 'php-ext':
            $ver = $str('version');
            $action = $str('action');
            $ext = $str('ext');
            if (!preg_match(RE_VER, $ver) || !in_array($action, ['install', 'remove'], true) || !array_key_exists($ext, PHP_EXT)) {
                fail('tham số không hợp lệ');
            }
            [$id, $err] = startRootJob(['php-ext', $ver, $action, $ext]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        /* ----- Node (fnm) ----- */
        case 'node':
            $action = $str('action');
            $ver = $str('version');
            if (binpath('fnm') === null) {
                fail('Chưa cài fnm. Cài: curl -fsSL https://fnm.vercel.app/install | bash');
            }
            if (!in_array($action, ['install', 'default'], true) || !preg_match('/^(lts-latest|latest|\d{1,2}(\.\d{1,3}){0,2})$/', $ver)) {
                fail('tham số không hợp lệ');
            }
            $q = escapeshellarg($ver);
            $script = $action === 'install'
                ? "fnm install $q\necho \"✔ Đã cài Node $ver\""
                : "fnm default $q\necho \"✔ Node mặc định = $ver\"";
            out(['ok' => true, 'job' => startUserJob("Node $action $ver", $script)]);

        default:
            fail('hành động không tồn tại', 404);
    }
}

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
    handleAct($act, is_array($in) ? $in : []);
}
?><!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="token" content="<?= htmlspecialchars(portalToken(), ENT_QUOTES) ?>">
<title>Dev Portal</title>
<style>
:root{
  --bg:#f5f6f8; --card:#ffffff; --text:#1c2130; --muted:#6b7385; --line:#e4e7ee;
  --ok:#1a9d5a; --warn:#d98a00; --bad:#d6403a; --accent:#3563e9; --bar:#e9ecf3; --code:#0f1420; --codetext:#d6dbe8;
}
@media (prefers-color-scheme: dark){
  :root{ --bg:#12151c; --card:#1b1f29; --text:#e6e9f0; --muted:#8c94a8; --line:#2a3040;
         --ok:#35c77f; --warn:#f0a928; --bad:#f2625c; --accent:#6f95ff; --bar:#2a3040; --code:#0b0e14; --codetext:#cfd5e4; }
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{padding:12px 20px 0;border-bottom:1px solid var(--line);background:var(--card);position:sticky;top:0;z-index:5}
.top{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding-bottom:10px}
h1{font-size:17px;margin:0}
h1 small{color:var(--muted);font-weight:400;margin-left:8px}
.bar-actions{display:flex;gap:10px;align-items:center;color:var(--muted);font-size:13px}
nav{display:flex;gap:2px;overflow-x:auto}
nav a{padding:8px 14px;border-bottom:2px solid transparent;color:var(--muted);cursor:pointer;white-space:nowrap;text-decoration:none}
nav a:hover{color:var(--text)}
nav a.on{color:var(--accent);border-color:var(--accent);font-weight:600}
button,select,input[type=text]{font:inherit;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:5px 10px}
button{cursor:pointer}
button:hover:not(:disabled){border-color:var(--accent)}
button:disabled{opacity:.45;cursor:not-allowed}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button.danger{color:var(--bad)}button.danger:hover:not(:disabled){border-color:var(--bad)}
button.sm{padding:2px 8px;font-size:12px;border-radius:6px}
label{cursor:pointer;display:inline-flex;gap:6px;align-items:center}
main{padding:20px;display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));max-width:1500px;margin:0 auto;align-items:start}
main[hidden]{display:none}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;min-width:0}
.card.wide{grid-column:1/-1}
.card h2{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:0 0 12px;font-weight:600}
table{width:100%;border-collapse:collapse}
th{font-size:12px;color:var(--muted);text-align:left;font-weight:500;padding:4px 8px 6px 0;border-bottom:1px solid var(--line)}
td{padding:7px 8px 7px 0;border-bottom:1px solid var(--line);vertical-align:middle}
tr:last-child td{border-bottom:0}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:8px;background:var(--muted)}
.dot.ok{background:var(--ok)}.dot.warn{background:var(--warn)}.dot.bad{background:var(--bad)}
.tag{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;border:1px solid var(--line);color:var(--muted);margin:0 4px 2px 0}
.tag.ok{color:var(--ok);border-color:var(--ok)}.tag.warn{color:var(--warn);border-color:var(--warn)}.tag.bad{color:var(--bad);border-color:var(--bad)}.tag.acc{color:var(--accent);border-color:var(--accent)}
button.tag{cursor:pointer;background:none}
.muted{color:var(--muted)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px}
.meter{margin:0 0 12px}
.meter .row{display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px}
.meter .track{height:8px;border-radius:99px;background:var(--bar);overflow:hidden}
.meter .fill{height:100%;background:var(--accent);border-radius:99px}
.meter .fill.warn{background:var(--warn)}.meter .fill.bad{background:var(--bad)}
.kv{display:grid;grid-template-columns:auto 1fr;gap:4px 16px}
.kv div:nth-child(odd){color:var(--muted)}
.err{color:var(--bad)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:8px}
.scroll{overflow-x:auto}
.form{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.form input[type=text]{min-width:180px}
.banner{grid-column:1/-1;border:1px solid var(--warn);color:var(--warn);border-radius:12px;padding:12px 16px;background:var(--card)}
.actions{display:flex;gap:4px;flex-wrap:wrap}
.pcard{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin-bottom:12px}
.pcard h3{margin:0 0 8px;font-size:15px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
pre.log{background:var(--code);color:var(--codetext);padding:12px;border-radius:8px;overflow:auto;max-height:55vh;margin:0;font:12.5px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
dialog{border:1px solid var(--line);border-radius:12px;background:var(--card);color:var(--text);padding:16px 18px;width:min(900px,94vw)}
dialog::backdrop{background:rgba(0,0,0,.45)}
dialog .head{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:10px}
dialog .head b{font-size:15px}
.copy{display:flex;gap:8px;align-items:center;margin:8px 0}
.copy code{flex:1;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:4px 8px;overflow:auto;white-space:nowrap}
</style>
</head>
<body>
<header>
  <div class="top">
    <h1>Dev Portal <small id="host"></small></h1>
    <div class="bar-actions">
      <span id="stamp">đang tải…</span>
      <label><input type="checkbox" id="auto" checked> tự làm mới (5s)</label>
      <button id="reload">Làm mới</button>
    </div>
  </div>
  <nav id="nav">
    <a data-tab="overview">Tổng quan</a>
    <a data-tab="services">Dịch vụ</a>
    <a data-tab="sites">Site</a>
    <a data-tab="db">Database</a>
    <a data-tab="php">PHP &amp; Node</a>
    <a data-tab="logs">Log</a>
    <a data-tab="system">Hệ thống</a>
  </nav>
</header>

<main id="tab-overview" class="tab">
  <section class="card" id="c-system"><h2>Hệ thống</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-ports"><h2>Cổng đang nghe</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-mysql"><h2>MySQL</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-redis"><h2>Redis</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-top"><h2>Tiến trình dùng nhiều RAM</h2><div class="muted">đang tải…</div></section>
</main>

<main id="tab-services" class="tab" hidden>
  <div class="banner" id="ctlwarn" hidden></div>
  <section class="card wide" id="c-services"><h2>Dịch vụ</h2><div class="muted">đang tải…</div></section>
  <section class="card wide"><h2>nginx</h2>
    <div class="actions"><button id="nginxTest">Kiểm tra cấu hình (nginx -t)</button></div>
  </section>
</main>

<main id="tab-sites" class="tab" hidden>
  <section class="card wide"><h2>Tạo site mới</h2>
    <form class="form" id="siteForm">
      <input type="text" id="sf-name" placeholder="ten-site (chữ thường, số, -)" required pattern="[a-z0-9][a-z0-9\-]{0,40}">
      <select id="sf-type">
        <option value="laravel">Laravel (composer create-project)</option>
        <option value="php">PHP trống (public/index.php)</option>
        <option value="git">Clone từ git</option>
      </select>
      <input type="text" id="sf-git" placeholder="https://github.com/user/repo.git" style="display:none;min-width:300px">
      <select id="sf-php"></select>
      <label><input type="checkbox" id="sf-db" checked> tạo database</label>
      <button class="primary" type="submit">Tạo site</button>
    </form>
    <div class="muted" id="sf-note"></div>
  </section>
  <section class="card wide" id="c-sites"><h2>Site (<span id="sitesdir"></span>)</h2><div id="t-sites" class="muted">đang tải…</div></section>
</main>

<main id="tab-db" class="tab" hidden>
  <section class="card wide"><h2>Tạo database</h2>
    <form class="form" id="dbForm">
      <input type="text" id="db-name" placeholder="ten_database" required pattern="[A-Za-z0-9_]{1,64}">
      <button class="primary" type="submit">Tạo</button>
    </form>
  </section>
  <section class="card wide" id="c-dbs"><h2>Database</h2><div class="muted">đang tải…</div></section>
</main>

<main id="tab-php" class="tab" hidden>
  <section class="card wide"><h2>Cài thêm phiên bản PHP</h2>
    <form class="form" id="phpInstallForm"><select id="pi-ver"></select><button class="primary" type="submit">Cài đặt</button>
      <span class="muted">Cài qua PPA ondrej/php, tự đặt pool chạy bằng user của bạn.</span></form>
  </section>
  <section class="card wide" id="c-phpv"><h2>Các bản PHP</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-node"><h2>Node.js (fnm)</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-tools"><h2>Công cụ</h2><div class="muted">đang tải…</div></section>
</main>

<main id="tab-logs" class="tab" hidden>
  <section class="card wide"><h2>Log</h2>
    <div class="form">
      <select id="lg-src"></select>
      <select id="lg-n"><option>100</option><option>200</option><option>500</option></select>
      <button id="lg-load" class="primary">Tải log</button>
      <label><input type="checkbox" id="lg-auto"> tự tải lại (5s)</label>
    </div>
    <pre class="log" id="lg-out">Chọn nguồn log rồi bấm “Tải log”.</pre>
  </section>
</main>

<main id="tab-system" class="tab" hidden>
  <section class="card wide"><h2>Cập nhật gói (apt)</h2>
    <div class="actions" style="margin-bottom:10px">
      <button id="aptUpdate">apt update</button>
      <button id="aptCheck">Kiểm tra gói cần nâng cấp</button>
      <button id="aptUpgrade" class="danger">apt upgrade</button>
    </div>
    <div id="upd" class="muted">Chưa kiểm tra.</div>
  </section>
</main>

<dialog id="con">
  <div class="head"><b id="con-title"></b><button id="con-close">Đóng</button></div>
  <div id="con-extra"></div>
  <pre class="log" id="con-out"></pre>
  <div class="muted" id="con-status" style="margin-top:8px"></div>
</dialog>

<script>
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const TOKEN = document.querySelector('meta[name=token]').content;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtBytes = (b) => {
  if (b == null) return '–';
  const u = ['B','KB','MB','GB','TB']; let i = 0;
  while (b >= 1024 && i < 4) { b /= 1024; i++; }
  return (i > 1 ? b.toFixed(1) : Math.round(b)) + ' ' + u[i];
};
const fmtDur = (s) => {
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d} ngày ${h} giờ` : h ? `${h} giờ ${m} phút` : `${m} phút`;
};
const num = (n) => Number(n ?? 0).toLocaleString('vi-VN');
const pct = (a, b) => (b ? Math.min(100, Math.round(a / b * 100)) : 0);
const level = (p) => (p >= 90 ? 'bad' : p >= 75 ? 'warn' : '');

let live = null, stat = null;
const ctl = () => !!(stat && stat.ctl);

/* ---------- gọi API ---------- */
async function get(part, qs = '') {
  const r = await fetch('?part=' + part + qs, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function post(act, body = {}) {
  try {
    const r = await fetch('?act=' + act, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Portal-Token': TOKEN },
      body: JSON.stringify(body),
    });
    return await r.json();
  } catch (e) {
    return { ok: false, error: 'Lỗi kết nối: ' + e.message };
  }
}

/* ---------- hộp thoại kết quả / theo dõi job ---------- */
const con = $('#con');
let jobTimer = null;
function openCon(title, extraHtml = '') {
  clearInterval(jobTimer);
  $('#con-title').textContent = title;
  $('#con-extra').innerHTML = extraHtml;
  $('#con-out').textContent = '';
  $('#con-status').textContent = '';
  if (!con.open) con.showModal();
}
$('#con-close').addEventListener('click', () => { clearInterval(jobTimer); con.close(); });
con.addEventListener('close', () => { clearInterval(jobTimer); refreshStatic(); refreshLive(); });

function showResult(title, r) {
  openCon(title);
  const text = r.out ?? r.error ?? '';
  $('#con-out').textContent = text || (r.ok ? '✔ Xong.' : 'Thất bại.');
  $('#con-status').innerHTML = r.ok ? '<span class="tag ok">thành công</span>' : '<span class="tag bad">lỗi</span>';
}

function followJob(id, title, extraHtml = '') {
  openCon(title, extraHtml);
  $('#con-status').textContent = 'đang chạy…';
  const tick = async () => {
    try {
      const j = await get('job', '&id=' + encodeURIComponent(id));
      const pre = $('#con-out');
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
      pre.textContent = j.log || '';
      if (atBottom) pre.scrollTop = pre.scrollHeight;
      if (j.done) {
        clearInterval(jobTimer);
        $('#con-status').innerHTML = j.code === 0 ? '<span class="tag ok">hoàn tất</span>' : `<span class="tag bad">lỗi (mã ${j.code})</span>`;
      }
    } catch (e) { $('#con-status').textContent = 'mất kết nối, đang thử lại…'; }
  };
  tick();
  jobTimer = setInterval(tick, 1500);
}

/* chạy một hành động rồi hiển thị: job (theo dõi) hoặc kết quả ngay */
async function run(title, act, body, extraHtml = '') {
  const r = await post(act, body);
  if (r.job) { followJob(r.job, title, extraHtml); return r; }
  showResult(title, r);
  return r;
}

/* ---------- Tab ---------- */
function showTab(name) {
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.tab === name));
  history.replaceState(null, '', '#' + name);
}
$('#nav').addEventListener('click', (e) => { const a = e.target.closest('a[data-tab]'); if (a) showTab(a.dataset.tab); });

/* ---------- Render: tổng quan ---------- */
function meter(label, used, total) {
  const p = pct(used, total);
  return `<div class="meter"><div class="row"><span>${esc(label)}</span><span class="muted">${fmtBytes(used)} / ${fmtBytes(total)} (${p}%)</span></div>
    <div class="track"><div class="fill ${level(p)}" style="width:${p}%"></div></div></div>`;
}
function renderSystem() {
  const s = live.system;
  $('#host').textContent = `${s.hostname} · ${s.user}`;
  $('#c-system').innerHTML = `<h2>Hệ thống</h2>
    ${meter('RAM của WSL', s.mem_used, s.mem_total)}
    ${s.swap_total ? meter('Swap', s.swap_used, s.swap_total) : ''}
    ${meter('Ổ đĩa /', s.disk_total - s.disk_free, s.disk_total)}
    <div class="kv">
      <div>Tải (1/5/15 phút)</div><div>${s.load.map((x) => x.toFixed(2)).join(' / ')} <span class="muted">(${s.cpus} CPU)</span></div>
      <div>Uptime WSL</div><div>${fmtDur(s.uptime)}</div>
      <div>Hệ điều hành</div><div>${esc(s.os)}</div>
      <div>Kernel</div><div class="mono">${esc(s.kernel)}</div>
    </div>`;
  $('#c-top').innerHTML = `<h2>Tiến trình dùng nhiều RAM</h2>
    <table><tr><th>Tiến trình</th><th class="num">PID</th><th class="num">RAM</th></tr>
    ${s.top.map((p) => `<tr><td class="mono">${esc(p.name)}</td><td class="num muted">${p.pid}</td><td class="num">${fmtBytes(p.rss)}</td></tr>`).join('')}
    </table>`;
}
function renderPorts() {
  $('#c-ports').innerHTML = `<h2>Cổng đang nghe</h2><table>
    <tr><th>Cổng</th><th>Dịch vụ</th><th>Trạng thái</th><th>Bind</th></tr>
    ${live.ports.map((p) => {
      const warn = p.listening && p.exposed && (p.port === 3306 || p.port === 6379);
      return `<tr><td class="mono">${p.port}</td><td>${esc(p.name)}</td>
        <td><span class="dot ${p.listening ? 'ok' : 'bad'}"></span>${p.listening ? 'đang nghe' : 'không nghe'}</td>
        <td class="mono ${warn ? 'err' : 'muted'}">${esc(p.bind.join(', ') || '–')}${warn ? ' ⚠ mở ra ngoài' : ''}</td></tr>`;
    }).join('')}</table>`;
}
function renderMysql() {
  const m = live.mysql;
  if (!m.ok) {
    $('#c-mysql').innerHTML = `<h2>MySQL</h2><div class="err">Không kết nối được: ${esc(m.error)}</div><div class="muted" style="margin-top:6px">Kiểm tra MYSQL_USER / MYSQL_PASS ở đầu file index.php.</div>`;
    $('#c-dbs').innerHTML = `<h2>Database</h2><div class="err">MySQL chưa sẵn sàng: ${esc(m.error)}</div>`;
    return;
  }
  $('#c-mysql').innerHTML = `<h2>MySQL</h2><div class="kv">
      <div>Phiên bản</div><div class="mono">${esc(m.version)}</div>
      <div>Uptime</div><div>${fmtDur(m.uptime)}</div>
      <div>Kết nối</div><div>${m.connections} / ${m.max_conn}</div>
      <div>Truy vấn</div><div>${num(m.queries)} <span class="muted">(chậm: ${num(m.slow)})</span></div>
      <div>Database</div><div>${m.databases.length}</div></div>`;
  $('#c-dbs').innerHTML = `<h2>Database</h2><div class="scroll"><table>
    <tr><th>Tên</th><th class="num">Bảng</th><th class="num">Dung lượng</th><th></th></tr>
    ${m.databases.map((d) => `<tr><td class="mono">${esc(d.name)}</td><td class="num">${d.tables_count}</td>
      <td class="num">${Number(d.mb).toLocaleString('vi-VN')} MB</td>
      <td><div class="actions"><button class="sm" data-act="db-backup" data-name="${esc(d.name)}">Sao lưu</button>
      <button class="sm danger" data-act="db-drop" data-name="${esc(d.name)}">Xóa</button></div></td></tr>`).join('')
      || '<tr><td colspan="4" class="muted">chưa có database</td></tr>'}
    </table></div><div class="muted" style="margin-top:8px">File sao lưu lưu ở ~/backup.</div>`;
}
function renderRedis() {
  const r = live.redis;
  if (!r.ok) { $('#c-redis').innerHTML = `<h2>Redis</h2><div class="err">${esc(r.error)}</div>`; return; }
  $('#c-redis').innerHTML = `<h2>Redis</h2><div class="kv">
    <div>Phiên bản</div><div class="mono">${esc(r.version)} <span class="muted">(${esc(r.role)})</span></div>
    <div>Uptime</div><div>${fmtDur(r.uptime)}</div>
    <div>RAM</div><div>${fmtBytes(r.memory)}${r.maxmem ? ` / ${fmtBytes(r.maxmem)}` : ' <span class="muted">(không giới hạn)</span>'}</div>
    <div>Số key</div><div>${num(r.keys)}</div>
    <div>Client</div><div>${r.clients}</div>
    <div>Tốc độ</div><div>${r.ops} lệnh/giây <span class="muted">(tổng ${num(r.commands)})</span></div></div>`;
}

/* ---------- Render: dịch vụ ---------- */
function renderServices() {
  const ver = (stat && stat.versions) || {};
  const dis = ctl() ? '' : ' disabled';
  $('#c-services').innerHTML = `<h2>Dịch vụ</h2><div class="scroll"><table>
    <tr><th>Dịch vụ</th><th>Phiên bản</th><th>Trạng thái</th><th>Tự chạy</th><th class="num">RAM</th><th>Thao tác</th></tr>
    ${live.services.map((s) => {
      const cls = !s.installed ? '' : s.state === 'active' ? 'ok' : s.state === 'activating' ? 'warn' : 'bad';
      const text = !s.installed ? 'chưa cài' : s.state + (s.sub && s.sub !== s.state ? ` (${s.sub})` : '');
      const u = esc(s.unit);
      const running = s.state === 'active';
      const can = s.installed ? '' : ' disabled';
      const reload = (s.unit === 'nginx' || s.unit.endsWith('-fpm'))
        ? `<button class="sm"${dis}${can} data-svc="reload" data-unit="${u}">Reload</button>` : '';
      return `<tr><td><span class="dot ${cls}"></span><b>${esc(s.label)}</b><div class="muted mono">${u}</div></td>
        <td class="mono">${esc(ver[s.unit] || '–')}</td>
        <td>${esc(text)}</td>
        <td class="muted">${esc(s.enabled || '–')}</td>
        <td class="num">${s.memory != null ? fmtBytes(s.memory) : '–'}</td>
        <td><div class="actions">
          ${running ? `<button class="sm"${dis}${can} data-svc="restart" data-unit="${u}">Restart</button><button class="sm danger"${dis}${can} data-svc="stop" data-unit="${u}">Stop</button>`
                    : `<button class="sm"${dis}${can} data-svc="start" data-unit="${u}">Start</button>`}
          ${reload}
          <button class="sm"${dis}${can} data-svc="${s.enabled === 'enabled' ? 'disable' : 'enable'}" data-unit="${u}">${s.enabled === 'enabled' ? 'Tắt tự chạy' : 'Bật tự chạy'}</button>
        </div></td></tr>`;
    }).join('')}</table></div>`;
}

/* ---------- Render: tĩnh (site, PHP, Node, công cụ, log) ---------- */
function phpOptions(selected, withDefault) {
  const vs = (stat?.php?.versions || []).map((v) => v.version);
  return (withDefault ? `<option value="default">PHP mặc định</option>` : '')
    + vs.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>PHP ${esc(v)}</option>`).join('');
}

function renderStatic() {
  if (!stat) return;
  const dis = ctl() ? '' : ' disabled';
  const warn = $('#ctlwarn');
  warn.hidden = ctl();
  warn.innerHTML = ctl() ? '' : '<b>Chưa cài devctl.</b> Hiện chỉ xem được; các nút thao tác (dịch vụ, PHP, apt…) bị tắt. Chạy trong WSL: <span class="mono">sudo bash install.sh</span>';

  /* site */
  const s = stat.sites;
  $('#sitesdir').textContent = s.base;
  $('#t-sites').className = '';
  $('#t-sites').innerHTML = `<div class="scroll"><table>
    <tr><th>Site</th><th>Laravel</th><th>PHP</th><th>Git</th><th>APP_ENV</th><th>Tình trạng</th><th>Thao tác</th></tr>
    ${s.items.map((i) => {
      const flags = [];
      if (!i.public) flags.push('<span class="tag warn">không có public/index.php</span>');
      if (!i.vendor) flags.push('<span class="tag warn">chưa composer install</span>');
      if (i.owner_issue) flags.push('<span class="tag bad">file thuộc user khác</span>');
      if (i.debug === 'true' && i.env && i.env !== 'local') flags.push('<span class="tag bad">APP_DEBUG=true</span>');
      const n = esc(i.name);
      return `<tr><td><a href="${esc(i.url)}" target="_blank" rel="noopener">${n}</a></td>
        <td class="mono">${esc(i.laravel || '–')}</td>
        <td><select data-sitephp="${n}"${dis}>${phpOptions(i.php || 'default', true).replace('value="default">PHP mặc định', `value="default">mặc định${s.default_php ? ' (' + esc(s.default_php) + ')' : ''}`)}</select></td>
        <td class="mono">${esc(i.branch || '–')}</td>
        <td>${esc(i.env || '–')}</td>
        <td>${flags.join('') || '<span class="tag ok">ổn</span>'}</td>
        <td><div class="actions">
          ${i.has_log ? `<button class="sm" data-sitelog="${n}">Log</button>` : ''}
          ${i.owner_issue ? `<button class="sm"${dis} data-sitechown="${n}">Sửa quyền</button>` : ''}
          <button class="sm danger" data-sitetrash="${n}">Xóa</button>
        </div></td></tr>`;
    }).join('') || '<tr><td colspan="7" class="muted">chưa có site nào</td></tr>'}
    </table></div>`;
  const sel = $('#sf-php'); const keep = sel.value;
  sel.innerHTML = phpOptions('default', true); if (keep) sel.value = keep;

  /* PHP */
  const p = stat.php;
  const installed = new Set(p.versions.map((v) => v.version));
  const pi = $('#pi-ver'); const keepPi = pi.value;
  pi.innerHTML = p.installable.filter((v) => !installed.has(v)).map((v) => `<option value="${v}">PHP ${v}</option>`).join('') || '<option value="">đã cài hết</option>';
  if (keepPi) pi.value = keepPi;
  $('#c-phpv').innerHTML = `<h2>Các bản PHP</h2>` + (p.versions.map((v) => `
    <div class="pcard"><h3>PHP ${esc(v.version)} <span class="muted mono">${esc(v.full || '')}</span>
      ${v.default ? '<span class="tag acc">mặc định</span>' : `<button class="sm"${dis} data-phpdefault="${esc(v.version)}">Đặt làm mặc định</button>`}
      ${v.fpm ? `<span class="tag ${v.fpm === 'active' ? 'ok' : 'bad'}">FPM ${esc(v.fpm)}</span>` : '<span class="tag">không có FPM</span>'}</h3>
      <div class="form" style="margin-bottom:8px">
        <select data-inikey="${esc(v.version)}">${p.ini_keys.map((k) => `<option value="${esc(k)}">${esc(k)}${v.ini[k] ? ' = ' + esc(v.ini[k]) : ''}</option>`).join('')}</select>
        <input type="text" data-inival="${esc(v.version)}" placeholder="giá trị mới (vd 512M)" style="min-width:150px">
        <button class="sm"${dis} data-iniapply="${esc(v.version)}">Áp dụng (fpm + cli)</button>
      </div>
      <div class="muted" style="font-size:12px">Extension (bấm để cài hoặc gỡ):</div>
      <div class="chips">${v.ext.map((e) => `<button class="tag ${e.on ? 'ok' : ''}"${dis} data-ext="${esc(e.name)}" data-extver="${esc(v.version)}" data-exton="${e.on ? 1 : 0}">${e.on ? '' : '+ '}${esc(e.name)}</button>`).join('')}</div>
    </div>`).join('') || '<div class="muted">Chưa tìm thấy PHP nào.</div>');

  /* Node */
  const nd = stat.node;
  $('#c-node').innerHTML = `<h2>Node.js (fnm)</h2>` + (nd.fnm ? `
    <form class="form" id="nodeForm"><input type="text" id="nd-ver" placeholder="22 hoặc lts-latest" required style="min-width:150px"><button class="primary" type="submit">Cài</button></form>
    <table><tr><th>Phiên bản</th><th></th></tr>
    ${nd.versions.map((v) => `<tr><td class="mono">v${esc(v.version)} ${v.default ? '<span class="tag acc">mặc định</span>' : ''}</td>
      <td>${v.default ? '' : `<button class="sm" data-nodedefault="${esc(v.version)}">Đặt mặc định</button>`}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">chưa cài phiên bản nào</td></tr>'}
    </table>` : '<div class="muted">Chưa cài fnm: <span class="mono">curl -fsSL https://fnm.vercel.app/install | bash</span></div>');

  $('#c-tools').innerHTML = `<h2>Công cụ</h2><table><tr><th>Tên</th><th>Phiên bản</th><th>Đường dẫn</th></tr>
    ${stat.tools.map((t) => `<tr><td><span class="dot ${t.path ? 'ok' : 'bad'}"></span>${esc(t.name)}</td>
      <td class="mono">${esc(t.version || (t.path ? '?' : 'không tìm thấy'))}</td>
      <td class="muted mono">${esc(t.path || '')}</td></tr>`).join('')}</table>`;

  /* log */
  const ls = $('#lg-src'); const keepL = ls.value;
  ls.innerHTML = Object.entries(stat.logs).map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('')
    + s.items.filter((i) => i.has_log).map((i) => `<option value="site:${esc(i.name)}">Laravel: ${esc(i.name)}</option>`).join('');
  if (keepL) ls.value = keepL;
}

/* ---------- Làm mới ---------- */
async function refreshLive() {
  try {
    live = await get('live');
    renderSystem(); renderPorts(); renderServices(); renderMysql(); renderRedis();
    $('#stamp').textContent = 'cập nhật ' + new Date(live.time * 1000).toLocaleTimeString('vi-VN');
  } catch (e) { $('#stamp').textContent = 'lỗi: ' + e.message; }
}
async function refreshStatic() {
  try { stat = await get('static'); renderStatic(); if (live) renderServices(); } catch (e) { /* bỏ qua */ }
}
let timer = null;
function schedule() { clearInterval(timer); if ($('#auto').checked) timer = setInterval(refreshLive, 5000); }

/* ---------- Sự kiện ---------- */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;

  if (d.svc) {
    if ((d.svc === 'stop' || d.svc === 'restart') && !confirm(`${d.svc} ${d.unit}?`)) return;
    await run(`${d.svc} ${d.unit}`, 'service', { unit: d.unit, action: d.svc });
  } else if (d.act === 'db-backup') {
    run('Sao lưu ' + d.name, 'db-backup', { name: d.name });
  } else if (d.act === 'db-drop') {
    const c = prompt(`XÓA database "${d.name}" vĩnh viễn?\nGõ lại đúng tên để xác nhận:`);
    if (c === null) return;
    const r = await post('db-drop', { name: d.name, confirm: c });
    showResult('Xóa database ' + d.name, r);
  } else if (d.sitetrash) {
    if (!confirm(`Chuyển site "${d.sitetrash}" vào thùng rác (~/.devportal/trash)?\nDatabase không bị xóa.`)) return;
    showResult('Xóa site ' + d.sitetrash, await post('site-trash', { name: d.sitetrash }));
  } else if (d.sitechown) {
    showResult('Sửa quyền ' + d.sitechown, await post('site-chown', { name: d.sitechown }));
  } else if (d.sitelog) {
    showTab('logs'); $('#lg-src').value = 'site:' + d.sitelog; loadLog();
  } else if (d.phpdefault) {
    if (!confirm(`Đặt PHP ${d.phpdefault} làm mặc định (CLI và các site chưa chọn riêng)?`)) return;
    showResult('PHP mặc định ' + d.phpdefault, await post('php-default', { version: d.phpdefault }));
  } else if (d.iniapply) {
    const key = $(`[data-inikey="${d.iniapply}"]`).value;
    const val = $(`[data-inival="${d.iniapply}"]`).value.trim();
    if (!val) { alert('Nhập giá trị mới.'); return; }
    run(`php.ini ${d.iniapply}: ${key} = ${val}`, 'php-ini', { version: d.iniapply, key, value: val });
  } else if (d.ext) {
    const on = d.exton === '1';
    if (!confirm(`${on ? 'Gỡ' : 'Cài'} extension ${d.ext} cho PHP ${d.extver}?`)) return;
    run(`${on ? 'Gỡ' : 'Cài'} ${d.ext} (PHP ${d.extver})`, 'php-ext', { version: d.extver, ext: d.ext, action: on ? 'remove' : 'install' });
  } else if (d.nodedefault) {
    run('Node mặc định ' + d.nodedefault, 'node', { action: 'default', version: d.nodedefault });
  }
});

document.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-sitephp]');
  if (!sel) return;
  const r = await post('site-php', { name: sel.dataset.sitephp, version: sel.value });
  showResult(`PHP cho ${sel.dataset.sitephp}`, r);
});

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = e.target.id;
  if (id === 'siteForm') {
    const name = $('#sf-name').value.trim();
    const type = $('#sf-type').value;
    const r = await post('site-create', {
      name, type, git_url: $('#sf-git').value.trim(), create_db: $('#sf-db').checked, php: $('#sf-php').value,
    });
    if (!r.ok) { showResult('Tạo site ' + name, r); return; }
    const extra = `<div class="muted">Thêm vào hosts của Windows (PowerShell quyền Admin), rồi mở <a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>:</div>
      <div class="copy"><code id="hostcmd">${esc(r.hosts)}</code><button type="button" class="sm" onclick="navigator.clipboard.writeText(document.getElementById('hostcmd').textContent)">Sao chép</button></div>
      ${r.warn ? `<div class="err">${esc(r.warn)}</div>` : ''}`;
    if (r.job) followJob(r.job, 'Tạo site ' + name, extra);
    else { showResult('Tạo site ' + name, { ok: true, out: '✔ Đã tạo ' + name }); $('#con-extra').innerHTML = extra; }
    $('#siteForm').reset(); $('#sf-git').style.display = 'none';
  } else if (id === 'dbForm') {
    const name = $('#db-name').value.trim();
    const r = await post('db-create', { name });
    showResult('Tạo database ' + name, r);
    if (r.ok) $('#dbForm').reset();
  } else if (id === 'phpInstallForm') {
    const v = $('#pi-ver').value;
    if (!v) return;
    if (!confirm(`Cài PHP ${v}? (apt, có thể mất vài phút)`)) return;
    run('Cài PHP ' + v, 'php-install', { version: v });
  } else if (id === 'nodeForm') {
    const v = $('#nd-ver').value.trim();
    if (v) run('Cài Node ' + v, 'node', { action: 'install', version: v });
  }
});

$('#sf-type').addEventListener('change', (e) => { $('#sf-git').style.display = e.target.value === 'git' ? '' : 'none'; });
$('#nginxTest').addEventListener('click', async () => showResult('nginx -t', await post('nginx-test')));

$('#aptUpdate').addEventListener('click', () => run('apt update', 'apt', { action: 'update' }));
$('#aptUpgrade').addEventListener('click', () => { if (confirm('Chạy apt upgrade? Các dịch vụ có thể bị khởi động lại.')) run('apt upgrade', 'apt', { action: 'upgrade' }); });
$('#aptCheck').addEventListener('click', async () => {
  const box = $('#upd');
  box.textContent = 'đang kiểm tra… (có thể mất vài giây)';
  try {
    const u = await get('updates');
    box.innerHTML = u.count === 0
      ? '<span class="tag ok">Mọi gói đã mới nhất</span> <span class="muted">(bấm "apt update" trước nếu chưa)</span>'
      : `<div><b>${u.count}</b> gói có bản mới</div><div class="scroll"><table style="margin-top:8px">
         ${u.items.slice(0, 60).map((x) => `<tr><td class="mono">${esc(x.name)}</td><td class="mono muted">${esc(x.old)}</td><td class="mono">→ ${esc(x.new)}</td></tr>`).join('')}
         </table></div>${u.count > 60 ? `<div class="muted">… và ${u.count - 60} gói khác</div>` : ''}`;
  } catch (e) { box.innerHTML = '<span class="err">Lỗi: ' + esc(e.message) + '</span>'; }
});

/* ---------- Log ---------- */
let logTimer = null;
async function loadLog() {
  const out = $('#lg-out');
  out.textContent = 'đang tải…';
  try {
    const j = await get('log', '&src=' + encodeURIComponent($('#lg-src').value) + '&n=' + $('#lg-n').value);
    out.textContent = j.ok ? (j.text || '(trống)') : 'Lỗi: ' + (j.error || '');
    out.scrollTop = out.scrollHeight;
  } catch (e) { out.textContent = 'Lỗi: ' + e.message; }
}
$('#lg-load').addEventListener('click', loadLog);
$('#lg-auto').addEventListener('change', (e) => {
  clearInterval(logTimer);
  if (e.target.checked) logTimer = setInterval(loadLog, 5000);
});

$('#reload').addEventListener('click', () => { refreshLive(); refreshStatic(); });
$('#auto').addEventListener('change', schedule);

showTab((location.hash || '#overview').slice(1) || 'overview');
refreshLive().then(refreshStatic);
schedule();
setInterval(refreshStatic, 60000);
</script>
</body>
</html>
