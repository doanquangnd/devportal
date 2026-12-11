<?php
declare(strict_types=1);

/* VPS Portal: job chạy ở máy local (build frontend) bằng systemd --user.
 * Log: ~/.vpsportal/jobs/<id>.log, dòng cuối "[exit:N]" khi xong (giống job của wsl/).
 */
if (!defined('VPSPORTAL')) { http_response_code(404); exit; }

const RE_LJOB = '/^l-[0-9a-f]{12}$/';

function ljobLog(string $id): string
{
    return dataDir('jobs') . "/$id.log";
}

function buildWork(string $srv, string $app): string
{
    return dataDir('build') . "/$srv-$app";
}

function artifactPath(string $srv, string $app, string $rel): string
{
    return buildWork($srv, $app) . "/out/$rel.tar.gz";
}

/** Chạy bin/build-local.sh trong một unit systemd --user. Trả id job local hoặc null. */
function startLocalBuild(string $title, array $args): array
{
    global $HOME;
    $uid = posix_getuid();
    if (!is_dir("/run/user/$uid/systemd")) {
        return ['ok' => false, 'error' => 'systemd --user chưa chạy (WSL cần systemd=true)'];
    }
    $id = 'l-' . bin2hex(random_bytes(6));
    $log = ljobLog($id);
    file_put_contents($log, "▶ $title\n");
    $script = realpath(__DIR__ . '/../bin/build-local.sh');
    $inner = 'bash "$0" "$@"; rc=$?; echo "[exit:$rc]"';
    $argv = ['/usr/bin/systemd-run', '--user', '--collect', '--quiet', '--unit=vpsportal-build-' . substr($id, 2) . '.service',
        '--description=VPS Portal build: ' . $title, '--working-directory=' . $HOME,
        '--setenv=HOME=' . $HOME, '--property=StandardOutput=append:' . $log, '--property=StandardError=append:' . $log,
        '--property=RuntimeMaxSec=1800', '--', '/bin/bash', '-c', $inner, $script, ...$args];
    $p = proc_open($argv, [0 => ['file', '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null,
        ['HOME' => $HOME, 'PATH' => '/usr/bin:/bin', 'XDG_RUNTIME_DIR' => "/run/user/$uid",
         'DBUS_SESSION_BUS_ADDRESS' => "unix:path=/run/user/$uid/bus"]);
    if (!is_resource($p)) {
        return ['ok' => false, 'error' => 'không chạy được systemd-run'];
    }
    $err = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    return proc_close($p) === 0 ? ['ok' => true, 'job' => $id] : ['ok' => false, 'error' => 'systemd-run: ' . trim($err)];
}

/** Đọc log job local từ offset (giống job-status bên VPS). */
function ljobStatus(string $id, int $off): array
{
    $log = ljobLog($id);
    if (!is_file($log)) {
        return ['ok' => false, 'error' => 'không có job ' . $id];
    }
    $f = fopen($log, 'rb');
    fseek($f, $off);
    $chunk = (string) fread($f, 256 * 1024);
    fclose($f);
    // không cắt ngang ký tự UTF-8 nhiều byte
    if ($chunk !== '' && !mb_check_encoding($chunk, 'UTF-8')) {
        for ($i = 1; $i <= 3 && $i < strlen($chunk); $i++) {
            if (mb_check_encoding(substr($chunk, 0, -$i), 'UTF-8')) {
                $chunk = substr($chunk, 0, -$i);
                break;
            }
        }
    }
    $all = (string) file_get_contents($log, false, null, max(0, filesize($log) - 200));
    $state = 'running';
    $code = null;
    if (preg_match('/\[exit:(\d+)\]\s*$/', $all, $m)) {
        $code = (int) $m[1];
        $state = $code === 0 ? 'done' : 'failed';
    }
    $art = preg_match('/^::artifact (\S+)$/m', (string) file_get_contents($log), $mm) ? $mm[1] : null;
    return ['ok' => true, 'job' => $id, 'state' => $state, 'code' => $code, 'text' => $chunk,
            'offset' => $off + strlen($chunk), 'artifact' => $art];
}
