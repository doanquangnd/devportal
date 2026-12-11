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

/* ---------- Backup: tải file thô từ VPS, đồng bộ về ~/.vpsportal/backups/<server>/<app>/ ---------- */

const RE_BAKFILE = '/^([a-z][a-z0-9-]{1,30})-(\d{8}-\d{6})(-pre)?\.tar$/';
const LOCAL_KEEP = 30;       // bản thường giữ ở máy mỗi app
const LOCAL_KEEP_PRE = 5;    // bản "trước restore"

function localBakDir(string $srv, string $app): string
{
    return dataDir('backups') . "/$srv/$app";
}

/** Gọi vpsctl, ghi stdout (dữ liệu thô) thẳng vào file. Trả null nếu ổn, chuỗi lỗi nếu không. */
function vpsctlToFile(array $srv, array $args, string $file, int $timeout = 600): ?string
{
    if (($e = sshMaster($srv)) !== null) {
        return $e;
    }
    $ef = tempnam(dataDir(), 'err');
    $p = proc_open(array_merge([sshBin()], sshOpts($srv), ['-o', 'ControlMaster=no', sshDest($srv), '--', remoteCommand($args)]),
        [0 => ['file', '/dev/null', 'r'], 1 => ['file', $file, 'w'], 2 => ['file', $ef, 'w']], $pipes, null, procEnv());
    if (!is_resource($p)) {
        @unlink($ef);
        return 'không chạy được ssh';
    }
    $end = mono() + $timeout;
    $code = null;
    while (mono() < $end) {
        $st = proc_get_status($p);
        if (!$st['running']) {
            $code = $st['exitcode'];
            break;
        }
        usleep(50000);
    }
    if ($code === null) {
        proc_terminate($p, 9);
        $code = 124;
    }
    proc_close($p);
    $err = (string) @file_get_contents($ef);
    @unlink($ef);
    $head = (string) @file_get_contents($file, false, null, 0, 600);
    if (str_starts_with($head, '{"ok":false')) {   // vpsctl báo lỗi bằng JSON
        $j = json_decode(trim((string) file_get_contents($file)), true);
        return is_array($j) ? (string) ($j['error'] ?? 'lỗi') : 'lỗi';
    }
    return $code === 0 ? null : (sshError($err, $code) ?: "lỗi $code");
}

/** Danh sách file backup ở máy: [app => [file => [size, sha256 ok?]]]. */
function localBackups(string $srv): array
{
    $res = [];
    foreach (glob(dataDir('backups') . "/$srv/*/*.tar") ?: [] as $f) {
        $b = basename($f);
        if (preg_match(RE_BAKFILE, $b, $m) && basename(dirname($f)) === $m[1]) {
            $sha = is_file("$f.sha256") ? strtok((string) file_get_contents("$f.sha256"), ' ') : null;
            $res[$m[1]][$b] = ['size' => filesize($f), 'sha256' => $sha, 'time' => filemtime($f)];
        }
    }
    return $res;
}

/** Kéo các bản backup còn thiếu về máy (kiểm tra SHA256), dọn bản cũ ở máy. */
function backupSync(array $srv, array $remote): array
{
    $got = [];
    $errors = [];
    foreach ($remote['apps'] ?? [] as $app => $info) {
        if (!preg_match('/^[a-z][a-z0-9-]{1,30}$/', (string) $app)) {
            continue;
        }
        $dir = localBakDir($srv['id'], $app);
        if (!is_dir($dir)) {
            mkdir($dir, 0700, true);
        }
        foreach ($info['backups'] ?? [] as $b) {
            $f = (string) $b['file'];
            if (!preg_match(RE_BAKFILE, $f, $m) || $m[1] !== $app || is_file("$dir/$f") || !preg_match('/^[0-9a-f]{64}$/', (string) $b['sha256'])) {
                continue;
            }
            $part = "$dir/$f.part";
            $e = vpsctlToFile($srv, ['backup-get', $app, $f], $part);
            if ($e === null && hash_file('sha256', $part) !== $b['sha256']) {
                $e = 'SHA256 không khớp';
            }
            if ($e !== null) {
                @unlink($part);
                $errors[] = "$f: $e";
                continue;
            }
            chmod($part, 0600);
            rename($part, "$dir/$f");
            file_put_contents("$dir/$f.sha256", $b['sha256'] . "  $f\n");
            touch("$dir/$f", (int) $b['time']);
            $got[] = $f;
        }
        // giữ LOCAL_KEEP bản thường + LOCAL_KEEP_PRE bản trước-restore (mới nhất theo tên)
        $files = array_map('basename', glob("$dir/*.tar") ?: []);
        rsort($files);
        foreach ([false => LOCAL_KEEP, true => LOCAL_KEEP_PRE] as $pre => $keep) {
            $grp = array_values(array_filter($files, static fn ($x) => str_ends_with($x, '-pre.tar') === (bool) $pre));
            foreach (array_slice($grp, $keep) as $old) {
                @unlink("$dir/$old");
                @unlink("$dir/$old.sha256");
            }
        }
    }
    @mkdir(dataDir('backups') . "/{$srv['id']}", 0700, true);
    @file_put_contents(dataDir('backups') . "/{$srv['id']}/.last-sync", (string) time());
    return ['got' => $got, 'errors' => $errors];
}
