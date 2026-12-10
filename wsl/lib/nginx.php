<?php
declare(strict_types=1);

/* Dev Portal: đọc và phân tích cấu hình nginx (không cần root: các file đều 0644).
 * Ghi/bật/tắt/xóa đi qua devctl nginx-conf (root, có kiểm tra + nginx -t + hoàn tác). */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const NGINX_DIRS    = ['conf.d', 'sites-available'];
const NGINX_MANAGED = ['00-devportal-map.conf', '01-devportal-log.conf'];
const RE_NGINX_NAME = '/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/';

/** Kiểm tra (thư mục, tên file) giống devctl; trả về đường dẫn hoặc null. */
function nginxPath(string $dir, string $name): ?string
{
    if (!in_array($dir, NGINX_DIRS, true) || !preg_match(RE_NGINX_NAME, $name) || str_contains($name, '..')) {
        return null;
    }
    if ($dir === 'conf.d' && !preg_match('/\.conf(\.disabled)?$/', $name)) {
        return null;
    }
    return "/etc/nginx/$dir/$name";
}

/**
 * Tìm các khối server { } và lấy thông tin chính.
 * @return list<array{names:string[], listen:string[], root:?string, proxy:?string, php:?string, ssl:bool, line:int}>
 */
function nginxParseServers(string $text): array
{
    // bỏ chú thích, giữ số dòng
    $clean = (string) preg_replace('/#[^\n]*/', '', $text);
    $tokens = [];
    preg_match_all('/"(?:[^"\\\\]|\\\\.)*"|\'(?:[^\'\\\\]|\\\\.)*\'|[{};]|[^\s{};]+/', $clean, $m, PREG_OFFSET_CAPTURE);
    foreach ($m[0] as [$t, $off]) {
        $tokens[] = [$t, substr_count($clean, "\n", 0, $off) + 1];
    }
    $servers = [];
    $depth = 0;
    $cur = null;
    $srvDepth = -1;
    $stmt = [];
    foreach ($tokens as [$t, $line]) {
        if ($t === '{') {
            if (($stmt[0] ?? '') === 'server' && count($stmt) === 1 && $cur === null) {
                $cur = ['names' => [], 'listen' => [], 'root' => null, 'proxy' => null, 'php' => null, 'ssl' => false, 'line' => $line];
                $srvDepth = $depth + 1;
            }
            $depth++;
            $stmt = [];
            continue;
        }
        if ($t === '}') {
            if ($cur !== null && $depth === $srvDepth) {
                $servers[] = $cur;
                $cur = null;
            }
            $depth--;
            $stmt = [];
            continue;
        }
        if ($t !== ';') {
            $stmt[] = trim($t, '"\'');
            continue;
        }
        if ($cur !== null && $stmt) {
            $d = strtolower($stmt[0]);
            $args = array_slice($stmt, 1);
            if ($d === 'server_name') {
                $cur['names'] = array_merge($cur['names'], $args);
            } elseif ($d === 'listen') {
                $cur['listen'][] = implode(' ', $args);
                if (in_array('ssl', $args, true)) {
                    $cur['ssl'] = true;
                }
            } elseif ($d === 'root' && $depth === $srvDepth) {
                $cur['root'] = $args[0] ?? null;
            } elseif ($d === 'proxy_pass' && $cur['proxy'] === null) {
                $cur['proxy'] = $args[0] ?? null;
            } elseif ($d === 'fastcgi_pass' && $cur['php'] === null) {
                $cur['php'] = $args[0] ?? null;
            } elseif ($d === 'ssl_certificate') {
                $cur['ssl'] = true;
            }
        }
        $stmt = [];
    }
    return $servers;
}

/** Danh sách file cấu hình (kèm khối server đã phân tích). */
function nginxConfFiles(): array
{
    $r = [];
    $enabled = [];
    foreach (glob('/etc/nginx/sites-enabled/*') ?: [] as $l) {
        $enabled[basename((string) (is_link($l) ? readlink($l) : $l))] = true;
    }
    foreach (NGINX_DIRS as $dir) {
        foreach (glob("/etc/nginx/$dir/*") ?: [] as $f) {
            $name = basename($f);
            if (!is_file($f) || nginxPath($dir, $name) === null) {
                continue;
            }
            $txt = (string) @file_get_contents($f);
            $r[] = [
                'dir'     => $dir,
                'name'    => $name,
                'enabled' => $dir === 'conf.d' ? !str_ends_with($name, '.disabled') : isset($enabled[$name]),
                'managed' => in_array(preg_replace('/\.disabled$/', '', $name), NGINX_MANAGED, true),
                'size'    => (int) filesize($f),
                'mtime'   => (int) filemtime($f),
                'servers' => nginxParseServers($txt),
            ];
        }
    }
    return $r;
}

/** Mọi khối server đang bật, kèm file chứa nó. */
function nginxServers(): array
{
    $out = [];
    foreach (nginxConfFiles() as $f) {
        if (!$f['enabled']) {
            continue;
        }
        foreach ($f['servers'] as $s) {
            $s['file'] = $f['dir'] . '/' . $f['name'];
            $out[] = $s;
        }
    }
    return $out;
}

/** Chạy devctl có truyền nội dung qua stdin. */
function devctlIn(array $args, string $stdin, int $timeout = 60): array
{
    if (!ctlReady()) {
        return ['ok' => false, 'code' => 127, 'out' => 'Chưa cài devctl/sudoers. Chạy: sudo bash install.sh'];
    }
    $cmd = 'timeout ' . $timeout . ' /usr/bin/sudo -n ' . escapeshellarg(DEVCTL) . ' '
        . implode(' ', array_map('escapeshellarg', $args)) . ' 2>&1';
    $p = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w']], $pipes);
    if (!is_resource($p)) {
        return ['ok' => false, 'code' => 1, 'out' => 'không chạy được devctl'];
    }
    fwrite($pipes[0], $stdin);
    fclose($pipes[0]);
    $out = (string) stream_get_contents($pipes[1]);
    fclose($pipes[1]);
    $code = proc_close($p);
    return ['ok' => $code === 0, 'code' => $code, 'out' => trim($out)];
}
