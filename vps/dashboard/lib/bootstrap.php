<?php
declare(strict_types=1);

/* VPS Portal: hằng số, lưu trữ (~/.vpsportal), token, danh sách server. */
if (!defined('VPSPORTAL')) { http_response_code(404); exit; }

const PORTAL_HOST  = 'vps.localhost';
const PORTAL_HOSTS = [PORTAL_HOST];
const VPSCTL       = '/usr/local/bin/vpsctl';
const PANEL_USER   = 'panel';
const RE_SRV_ID    = '/^[a-z0-9][a-z0-9-]{0,30}$/';
const RE_JOB_ID    = '/^\d{8}-\d{6}-[0-9a-f]{4}$/';
const RE_ARG       = '/^[A-Za-z0-9@._-]{1,64}$/';   // tham số gửi cho vpsctl (vpsctl còn kiểm tra kỹ hơn)
const RE_CHAIN     = '/^@dc\.[0-9a-f]{16}$/';   // token chuỗi deploy (dashboard sinh lúc bấm Deploy): dấu deploy theo app ở vpsctl
const SVC_ACTIONS  = ['start', 'stop', 'restart', 'reload', 'enable', 'disable'];
const RE_SSH_USER  = '/^[a-z_][a-z0-9_-]{0,31}$/';
// hostname (có dấu chấm hoặc không), IPv4, IPv6 (không ngoặc)
const RE_HOSTNAME  = '/^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/';

$HOME = (string) (getenv('HOME') ?: (posix_getpwuid(posix_geteuid())['dir'] ?? '/tmp'));
if (PHP_SAPI !== 'cli' && !getenv('HOME')) {
    putenv("HOME=$HOME");
}

/** Thư mục dữ liệu: key SSH, known_hosts, socket ControlMaster, danh sách server, cache trạng thái. */
function dataDir(string $sub = ''): string
{
    global $HOME;
    $d = (getenv('VPSPORTAL_DATA') ?: "$HOME/.vpsportal") . ($sub !== '' ? "/$sub" : '');
    if (!is_dir($d)) {
        @mkdir($d, 0700, true);
    }
    return $d;
}

function out(array $d, int $code = 200): never
{
    if (PHP_SAPI === 'cli' && defined('VPSPORTAL_TEST')) {
        throw new OutException($d);
    }
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($d, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

/** Cho test: out() ném lỗi chứa dữ liệu thay vì exit. */
final class OutException extends RuntimeException
{
    public function __construct(public readonly array $data)
    {
        parent::__construct('out');
    }
}

function fail(string $msg, int $code = 200): never
{
    out(['ok' => false, 'error' => $msg], $code);
}

function portalToken(): string
{
    $f = dataDir() . '/token';
    if (!is_file($f)) {
        file_put_contents($f, bin2hex(random_bytes(24)));
        chmod($f, 0600);
    }
    return trim((string) file_get_contents($f));
}

/** Ghi file nguyên tử (ghi tạm rồi đổi tên), quyền 600. */
function writeAtomic(string $file, string $data): bool
{
    $tmp = $file . '.tmp' . bin2hex(random_bytes(3));
    if (file_put_contents($tmp, $data, LOCK_EX) === false) {
        return false;
    }
    chmod($tmp, 0600);
    return rename($tmp, $file);
}

/* ---------- Danh sách server: ~/.vpsportal/servers.json ---------- */

function servers(): array
{
    $f = dataDir() . '/servers.json';
    $d = is_file($f) ? json_decode((string) file_get_contents($f), true) : [];
    return is_array($d) ? array_values(array_filter($d, 'is_array')) : [];
}

function server(string $id): ?array
{
    foreach (servers() as $s) {
        if (($s['id'] ?? '') === $id) {
            return $s;
        }
    }
    return null;
}

/** Kiểm tra + chuẩn hóa dữ liệu server từ form. Trả [server, lỗi]. */
function serverValidate(array $in): array
{
    $s = [
        'id'   => strtolower(trim((string) ($in['id'] ?? ''))),
        'name' => trim((string) ($in['name'] ?? '')),
        'host' => strtolower(trim((string) ($in['host'] ?? ''))),
        'port' => (int) ($in['port'] ?? 22),
        'user' => trim((string) ($in['user'] ?? PANEL_USER)) ?: PANEL_USER,
    ];
    if ($s['id'] === '') {
        $s['id'] = trim((string) preg_replace('/[^a-z0-9]+/', '-', strtolower($s['name'] ?: $s['host'])), '-');
        $s['id'] = substr($s['id'], 0, 31) ?: 'vps';
    }
    if (!preg_match(RE_SRV_ID, $s['id'])) {
        return [null, 'mã server chỉ gồm a-z, 0-9, - (tối đa 31 ký tự)'];
    }
    if ($s['name'] === '') {
        $s['name'] = $s['id'];
    }
    if (mb_strlen($s['name']) > 60 || preg_match('/[\x00-\x1f<>]/', $s['name'])) {
        return [null, 'tên hiển thị không hợp lệ'];
    }
    $isIp = filter_var($s['host'], FILTER_VALIDATE_IP) !== false;
    if (!$isIp && !preg_match(RE_HOSTNAME, $s['host'])) {
        return [null, 'host phải là tên miền hoặc địa chỉ IP'];
    }
    if ($s['port'] < 1 || $s['port'] > 65535) {
        return [null, 'cổng SSH không hợp lệ'];
    }
    if (!preg_match(RE_SSH_USER, $s['user'])) {
        return [null, 'user SSH không hợp lệ'];
    }
    return [$s, null];
}

function serverSave(array $s): bool
{
    $list = servers();
    $found = false;
    foreach ($list as $i => $x) {
        if ($x['id'] === $s['id']) {
            $list[$i] = $s + $x;
            $found = true;
        }
    }
    if (!$found) {
        $list[] = $s + ['added' => time()];
    }
    return writeAtomic(dataDir() . '/servers.json', json_encode($list, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}

function serverDelete(string $id): bool
{
    $list = array_values(array_filter(servers(), static fn ($s) => $s['id'] !== $id));
    @unlink(dataDir('cache') . "/$id.json");
    @unlink(dataDir('cache') . "/$id.inventory.json");
    return writeAtomic(dataDir() . '/servers.json', json_encode($list, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}

/* ---------- Cache trạng thái gần nhất (xem được khi mất kết nối) ---------- */

function cachePut(string $id, array $status): void
{
    writeAtomic(dataDir('cache') . "/$id.json", json_encode($status, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}

function cacheGet(string $id): ?array
{
    $f = dataDir('cache') . "/$id.json";
    $d = is_file($f) ? json_decode((string) file_get_contents($f), true) : null;
    return is_array($d) ? $d : null;
}
