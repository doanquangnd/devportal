<?php
declare(strict_types=1);

/* VPS Portal: gọi vpsctl trên VPS qua SSH.
 *
 * - Key riêng của dashboard (~/.vpsportal/id_ed25519), known_hosts riêng, BatchMode (không bao giờ hỏi mật khẩu).
 * - ControlMaster: một kết nối nền giữ 10 phút, các lệnh sau đi qua socket → ~50ms thay vì ~400ms.
 *   Master được mở riêng bằng `ssh -fN` với stdio về /dev/null để không giữ pipe của PHP.
 * - Lệnh từ xa: ssh nối các tham số thành MỘT chuỗi cho shell bên VPS chạy → từng tham số đều escapeshellarg.
 * - proc_open với mảng argv: không qua shell bên local.
 */
if (!defined('VPSPORTAL')) { http_response_code(404); exit; }

const SSH_CONNECT_TIMEOUT = 8;
const SSH_PERSIST = 600;

/** Giây theo đồng hồ đơn điệu: đồng hồ hệ thống có thể bị chỉnh nhảy (WSL + timesyncd), không dùng để đo hết giờ. */
function mono(): float
{
    return hrtime(true) / 1e9;
}

function sshBin(): string
{
    // test thay ssh bằng script giả (chỉ đọc biến môi trường ở CLI, php-fpm không có)
    $t = PHP_SAPI === 'cli' ? getenv('VPSPORTAL_SSH') : false;
    return $t ?: '/usr/bin/ssh';
}

function sshKey(): string
{
    return dataDir() . '/id_ed25519';
}

/** Tạo key ed25519 cho dashboard nếu chưa có. Trả public key. */
function sshEnsureKey(): ?string
{
    $k = sshKey();
    if (!is_file($k)) {
        $p = proc_open(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'vps-portal@' . gethostname(), '-f', $k],
            [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
        if (!is_resource($p) || proc_close($p) !== 0) {
            return null;
        }
    }
    $pub = @file_get_contents("$k.pub");
    return $pub === false ? null : trim($pub);
}

/** Tùy chọn ssh chung (không gồm đích). */
function sshOpts(array $srv): array
{
    $o = [
        '-i', sshKey(),
        '-p', (string) (int) $srv['port'],
        '-o', 'IdentitiesOnly=yes',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'UserKnownHostsFile=' . dataDir() . '/known_hosts',
        '-o', 'GlobalKnownHostsFile=/dev/null',
        '-o', 'ConnectTimeout=' . SSH_CONNECT_TIMEOUT,
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=2',
        '-o', 'ControlPath=' . dataDir('cm') . '/%C',
        '-F', '/dev/null',   // không đọc ~/.ssh/config của người dùng: hành vi cố định
    ];
    return $o;
}

function sshDest(array $srv): string
{
    return $srv['user'] . '@' . $srv['host'];
}

/** Lệnh gửi sang VPS (một chuỗi, mỗi tham số đã được trích dẫn cho sh). */
function remoteCommand(array $args): string
{
    foreach ($args as $a) {
        if (!is_string($a) || str_contains($a, "\0")) {
            throw new InvalidArgumentException('tham số không hợp lệ');
        }
    }
    return implode(' ', array_map('escapeshellarg', array_merge(['sudo', '-n', VPSCTL], $args)));
}

/** Môi trường tối thiểu cho tiến trình con (test được truyền thêm biến FAKE_SSH_*). */
function procEnv(): array
{
    $env = ['HOME' => $GLOBALS['HOME'], 'PATH' => '/usr/bin:/bin', 'LC_ALL' => 'C.UTF-8'];
    if (PHP_SAPI === 'cli' && getenv('VPSPORTAL_SSH')) {
        foreach (['FAKE_SSH_MODE', 'FAKE_SSH_LOG', 'VPSCTL_STATE', 'VPSCTL_APPS_ROOT', 'VPSCTL_BACKUP_ROOT', 'VPSCTL_CI_AK', 'VPSCTL_UNIT_DIR', 'VPSCTL_LEFTOVER_ROOTS'] as $k) {
            if (($v = getenv($k)) !== false) {
                $env[$k] = $v;
            }
        }
    }
    return $env;
}

/** Chạy argv, chờ tối đa $timeout giây. Trả [mã thoát, stdout, stderr]. */
function runArgv(array $argv, int $timeout, ?string $stdin = null): array
{
    $spec = [0 => $stdin === null ? ['file', '/dev/null', 'r'] : ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $p = proc_open($argv, $spec, $pipes, null, procEnv());
    if (!is_resource($p)) {
        return [127, '', 'không chạy được ' . $argv[0]];
    }
    if ($stdin !== null) {
        fwrite($pipes[0], $stdin);
        fclose($pipes[0]);
    }
    stream_set_blocking($pipes[1], false);
    stream_set_blocking($pipes[2], false);
    $out = $err = '';
    $end = mono() + $timeout;
    $timedOut = false;
    while (true) {
        $r = array_filter([$pipes[1], $pipes[2]], static fn ($s) => !feof($s));
        if (!$r) {
            break;
        }
        $left = $end - mono();
        if ($left <= 0) {
            $timedOut = true;
            break;
        }
        $w = $e = null;
        if (@stream_select($r, $w, $e, (int) $left, (int) (fmod($left, 1) * 1e6)) === false) {
            break;
        }
        foreach ($r as $s) {
            $chunk = (string) fread($s, 65536);
            if ($s === $pipes[1]) {
                $out .= $chunk;
            } else {
                $err .= $chunk;
            }
        }
        if (strlen($out) > 16 << 20) {   // 16MB là quá đủ cho JSON trạng thái
            $timedOut = true;
            break;
        }
    }
    if ($timedOut) {
        proc_terminate($p, 9);
    }
    fclose($pipes[1]);
    fclose($pipes[2]);
    $code = proc_close($p);
    return [$timedOut ? 124 : $code, $out, $err];
}

/** Chạy argv mà không giữ pipe (stdout bỏ, stderr ghi file tạm), chờ tiến trình chính thoát. Trả [mã, stderr]. */
function runDetached(array $argv, int $timeout): array
{
    $ef = tempnam(dataDir(), 'err');
    $p = proc_open($argv, [0 => ['file', '/dev/null', 'r'], 1 => ['file', '/dev/null', 'w'], 2 => ['file', $ef, 'w']],
        $pipes, null, procEnv());
    if (!is_resource($p)) {
        @unlink($ef);
        return [127, 'không chạy được ' . $argv[0]];
    }
    $end = mono() + $timeout;
    $code = null;
    while (mono() < $end) {
        $st = proc_get_status($p);
        if (!$st['running']) {
            $code = $st['exitcode'];
            break;
        }
        usleep(20000);
    }
    if ($code === null) {
        proc_terminate($p, 9);
        $code = 124;
    }
    proc_close($p);
    $err = (string) @file_get_contents($ef);
    @unlink($ef);
    return [$code, $err];
}

/** Mở (nếu chưa có) kết nối nền ControlMaster. Trả null nếu ổn, chuỗi lỗi nếu không. */
function sshMaster(array $srv): ?string
{
    $opts = sshOpts($srv);
    [$code] = runArgv(array_merge([sshBin()], $opts, ['-O', 'check', sshDest($srv)]), 5);
    if ($code === 0) {
        return null;
    }
    // -f: tách ra chạy nền sau khi xác thực xong; -N: không chạy lệnh.
    // stdout → /dev/null, stderr → file tạm (không dùng pipe: tiến trình nền có thể giữ pipe mở,
    // PHP sẽ chờ EOF tới hết giờ). Chỉ chờ tiến trình ssh ban đầu thoát.
    [$code, $err] = runDetached(array_merge([sshBin()], $opts, [
        '-o', 'ControlMaster=yes', '-o', 'ControlPersist=' . SSH_PERSIST, '-f', '-N', sshDest($srv),
    ]), SSH_CONNECT_TIMEOUT + 7);
    if ($code !== 0) {
        return sshError($err, $code);
    }
    return null;
}

/** Lỗi ssh dễ hiểu. */
function sshError(string $err, int $code): string
{
    $e = trim(implode("\n", array_filter(explode("\n", $err), static fn ($l) => !preg_match('/^Warning: Permanently added/i', $l))));
    $hint = match (true) {
        $code === 124 => 'Quá thời gian chờ.',
        str_contains($e, 'Permission denied') => 'VPS từ chối key: chạy install-remote.sh để thêm key của dashboard cho user panel.',
        str_contains($e, 'REMOTE HOST IDENTIFICATION HAS CHANGED') || str_contains($e, 'Host key verification failed')
            => 'Host key của VPS đã đổi (cài lại VPS?). Nếu chắc chắn, bấm "Quên host key" rồi kết nối lại.',
        str_contains($e, 'Connection refused') => 'Cổng SSH đóng hoặc sai cổng.',
        str_contains($e, 'timed out') || str_contains($e, 'No route to host') => 'Không tới được VPS (mạng/firewall).',
        str_contains($e, 'Could not resolve hostname') => 'Không phân giải được tên host.',
        str_contains($e, 'sudo: a password is required') || str_contains($e, 'sudo:') => 'User trên VPS chưa được phép chạy vpsctl bằng sudo (chạy lại install-remote.sh).',
        str_contains($e, 'vpsctl: command not found') || str_contains($e, 'No such file') => 'VPS chưa cài vpsctl (chạy install-remote.sh).',
        default => '',
    };
    return trim($hint . ($e !== '' ? "\n" . mb_substr($e, 0, 800) : ''));
}

/**
 * Gọi vpsctl trên VPS. Trả mảng JSON của vpsctl (luôn có 'ok');
 * lỗi kết nối → ['ok' => false, 'error' => ..., 'conn' => false].
 */
function vpsctl(array $srv, array $args, int $timeout = 30, ?string $stdin = null): array
{
    if (!is_file(sshKey())) {
        return ['ok' => false, 'conn' => false, 'error' => 'Dashboard chưa có key SSH (~/.vpsportal/id_ed25519): chạy install-remote.sh.'];
    }
    if (($e = sshMaster($srv)) !== null) {
        return ['ok' => false, 'conn' => false, 'error' => $e];
    }
    $t = mono();
    [$code, $out, $err] = runArgv(array_merge([sshBin()], sshOpts($srv), [
        '-o', 'ControlMaster=no', sshDest($srv), '--', remoteCommand($args),
    ]), $timeout, $stdin);
    $ms = (int) round((mono() - $t) * 1000);
    $j = json_decode(trim($out), true);
    if (is_array($j) && isset($j['ok'])) {
        $j['_ms'] = $ms;
        return $j;
    }
    // ssh trả 255 khi lỗi kết nối; còn lại là lỗi của lệnh bên VPS (sudo, không có vpsctl…)
    return ['ok' => false, 'conn' => $code !== 255, 'error' => sshError($err . "\n" . $out, $code) ?: "lỗi $code", '_ms' => $ms];
}

/** Đóng kết nối nền (khi sửa/xóa server). */
function sshClose(array $srv): void
{
    runArgv(array_merge([sshBin()], sshOpts($srv), ['-O', 'exit', sshDest($srv)]), 5);
}

/** Dấu vân tay host key đã lưu (để người dùng đối chiếu). */
function hostKeyFingerprint(array $srv): ?string
{
    $kh = dataDir() . '/known_hosts';
    if (!is_file($kh)) {
        return null;
    }
    $name = (int) $srv['port'] === 22 ? $srv['host'] : '[' . $srv['host'] . ']:' . (int) $srv['port'];
    [$code, $out] = runArgv(['ssh-keygen', '-l', '-F', $name, '-f', $kh], 5);
    return $code === 0 && preg_match('/(SHA256:\S+)/', $out, $m) ? $m[1] : null;
}

function hostKeyForget(array $srv): void
{
    $name = (int) $srv['port'] === 22 ? $srv['host'] : '[' . $srv['host'] . ']:' . (int) $srv['port'];
    runArgv(['ssh-keygen', '-R', $name, '-f', dataDir() . '/known_hosts'], 5);
    @unlink(dataDir() . '/known_hosts.old');
}
