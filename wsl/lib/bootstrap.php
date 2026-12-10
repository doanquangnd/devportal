<?php
declare(strict_types=1);

/* Dev Portal: cấu hình, môi trường chạy lệnh, hàm tiện ích, devctl, tác vụ nền.
 * Dùng chung cho index.php (web) và collector.php (CLI). */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

/* ---------- CẤU HÌNH (sửa ở đây) ---------- */
const MYSQL_HOST = '127.0.0.1';
const MYSQL_PORT = 3306;
const MYSQL_USER = 'dev';
const MYSQL_PASS = 'dev';
const REDIS_HOST = '127.0.0.1';
const REDIS_PORT = 6379;
const SITES_DIR  = '';      // để trống = ~/workspace/projects/laravel (nên khớp /etc/devportal.conf)
// .localhost: trình duyệt (Chrome/Edge/Firefox) tự trỏ *.localhost về 127.0.0.1, không cần file hosts của Windows
const SITE_TLD   = 'localhost';
const PORTAL_HOST = 'portal.' . SITE_TLD;
const PORTAL_HOSTS = [PORTAL_HOST, 'localhost', '127.0.0.1'];
const CERT_NAME  = 'dev';        // ~/.certs/dev.pem + dev-key.pem (mkcert: *.localhost, localhost, IP)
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
/* Cài đặt sửa được trên giao diện (tab Cài đặt), lưu ở ~/.devportal/settings.json.
 * khóa => [mặc định, nhỏ nhất, lớn nhất, nhãn]  (chuỗi: [mặc định, regex, null, nhãn]) */
const SETTINGS_SCHEMA = [
    'health_every'     => [1, 1, 60, 'Health check site mỗi (phút)'],
    'keep_raw_hours'   => [48, 6, 168, 'Giữ mẫu từng phút (giờ)'],
    'keep_rollup_days' => [30, 7, 365, 'Giữ dữ liệu gộp 5 phút (ngày)'],
    'keep_alert_days'  => [30, 7, 365, 'Giữ lịch sử cảnh báo (ngày)'],
    'toast'            => [false, null, null, 'Thông báo Windows khi có cảnh báo mới'],
    'toast_resolved'   => [false, null, null, 'Thông báo Windows khi cảnh báo hết'],
    'projects_dir'     => ['', '#^(/[^\0]{1,250})?$#', null, 'Thư mục dự án (trống = ~/workspace/projects)'],
    'vhdx_path'        => ['', '#^(/mnt/[a-z]/[^\0]{1,250}\.vhdx)?$#i', null, 'Đường dẫn ext4.vhdx (trống = tự tìm)'],
    'win_mem'          => [true, null, null, 'Đo RAM VmmemWSL bên Windows (powershell.exe, 5 phút/lần)'],
    'editor'           => ['vscode', '/^(vscode|cursor)$/', null, 'Mở dự án bằng (vscode hoặc cursor)'],
    'backup_dbs'       => ['', '/^(\*|[A-Za-z0-9_]{1,64}(,[A-Za-z0-9_]{1,64}){0,30})?$/', null, 'Tự sao lưu database (tên cách nhau bởi dấu phẩy, * = tất cả, trống = tắt)'],
    'backup_hour'      => [3, 0, 23, 'Giờ tự sao lưu (0–23)'],
    'backup_keep'      => [7, 1, 60, 'Số bản tự sao lưu giữ lại cho mỗi database'],
];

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

/** Cài đặt người dùng: ~/.devportal/settings.json (giai đoạn 5 sẽ có trang để sửa). */
function settingsPath(): string
{
    global $HOME;
    return "$HOME/.devportal/settings.json";
}

function settings(): array
{
    static $s = null;
    if ($s === null) {
        $j = json_decode((string) @file_get_contents(settingsPath()), true);
        $s = is_array($j) ? $j : [];
    }
    return $s;
}

/** Ghi đè một phần cài đặt (gộp nông theo khóa cấp 1), ghi nguyên tử. */
function settingsSave(array $patch): bool
{
    $cur = settings();
    foreach ($patch as $k => $val) {
        $cur[$k] = $val;
    }
    $f = settingsPath();
    @mkdir(dirname($f), 0700, true);
    $tmp = $f . '.tmp';
    if (file_put_contents($tmp, json_encode($cur, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n") === false) {
        return false;
    }
    @chmod($tmp, 0600);
    return rename($tmp, $f);
}

/** Một giá trị cài đặt chung, đã kiểm tra kiểu và giới hạn (sai thì dùng mặc định). */
function cfg(string $key): mixed
{
    $def = SETTINGS_SCHEMA[$key][0];
    return cfgNormalize($key, settings()[$key] ?? $def) ?? $def;
}

/** Chuẩn hóa giá trị theo SETTINGS_SCHEMA; null = không hợp lệ. */
function cfgNormalize(string $key, mixed $x): mixed
{
    if (!isset(SETTINGS_SCHEMA[$key])) {
        return null;
    }
    [$def, $a, $b] = SETTINGS_SCHEMA[$key];
    if (is_bool($def)) {
        return is_bool($x) ? $x : null;
    }
    if (is_int($def)) {
        return (is_int($x) || (is_string($x) && ctype_digit($x))) && (int) $x >= $a && (int) $x <= $b ? (int) $x : null;
    }
    return is_string($x) && preg_match($a, trim($x)) ? trim($x) : null;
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

/* ---------- Chạy chương trình Windows (.exe) qua interop của WSL ----------
 * Interop cần socket AF_VSOCK, nhưng php8.3-fpm.service có RestrictAddressFamilies=AF_INET AF_INET6
 * AF_NETLINK AF_UNIX → gọi thẳng từ PHP-FPM lỗi "UtilBindVsockAnyPort: socket failed 97".
 * Vì vậy chạy .exe trong một unit tạm của systemd --user (không bị giới hạn), nói chuyện qua
 * unix socket của user bus. $wait=false: không chờ (explorer, toast). Trả về [mã thoát, output]. */
function winExec(array $argv, int $timeout = 30, bool $wait = true): array
{
    global $HOME;
    $uid = posix_getuid();
    $env = 'env HOME=' . escapeshellarg($HOME) . ' XDG_RUNTIME_DIR=/run/user/' . $uid
        . ' DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/' . $uid . '/bus LC_ALL=C.UTF-8 ';
    $args = ['--user', '--quiet', '--collect', '--working-directory=/mnt/c',
             '--property=RuntimeMaxSec=' . max(5, $timeout)];
    if ($wait) {
        array_push($args, '--wait', '--pipe');
    }
    // systemd mở rộng $VAR / ${VAR} trong lệnh (đối số bắt đầu bằng $ bị thay bằng biến rỗng): "$$" = dấu $ thật
    $argv = array_map(static fn ($a) => str_replace('$', '$$', (string) $a), $argv);
    $cmd = $env . 'timeout ' . ($timeout + 5) . ' systemd-run ' . implode(' ', array_map('escapeshellarg', $args))
        . ' -- ' . implode(' ', array_map('escapeshellarg', $argv)) . ' 2>&1 </dev/null';
    $out = [];
    exec($cmd, $out, $code);
    // bỏ dòng cảnh báo của WSL/PowerShell không liên quan tới kết quả
    $out = array_filter($out, static fn ($l) => !preg_match('/^<\d>WSL \(|UNC paths are not supported|CMD.EXE was started/i', $l));
    return [$code, trim(implode("\n", $out))];
}

const POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';

/** Chạy một đoạn PowerShell, trả về [mã thoát, output]. */
function powershell(string $script, int $timeout = 30, bool $wait = true): array
{
    if (!is_file(POWERSHELL)) {
        return [127, 'không tìm thấy powershell.exe (interop của WSL tắt?)'];
    }
    return winExec([POWERSHELL, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', $script], $timeout, $wait);
}
