<?php
declare(strict_types=1);

/* Dev Portal: chạy dev server / worker của dự án và quản lý cổng đang nghe.
 * Tác vụ chạy dưới dạng systemd user unit (dp-*.service): nằm ngoài cgroup của php-fpm nên
 * restart php-fpm không giết chúng, dừng thì systemd dọn cả cây tiến trình (npm → node → esbuild).
 * Lệnh chỉ lấy từ danh sách tính sẵn (script trong package.json, lệnh artisan cố định):
 * trình duyệt gửi (đường dẫn dự án, mã tác vụ), không bao giờ gửi lệnh. */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const RE_UNIT        = '/^dp-[a-z0-9-]{1,90}\.service$/';
const NPM_TASKS      = ['dev', 'serve', 'start', 'preview', 'watch', 'build', 'storybook'];
const PROC_LOG_MAX   = 2 * 1024 * 1024;

function procsDir(): string
{
    global $HOME;
    $d = "$HOME/.devportal/procs";
    if (!is_dir($d)) {
        @mkdir($d, 0700, true);
    }
    return $d;
}

function slug(string $s, int $max = 40): string
{
    return substr(trim((string) preg_replace('/[^a-z0-9]+/', '-', strtolower($s)), '-'), 0, $max) ?: 'x';
}

/** Gọi systemctl/systemd-run --user (cần XDG_RUNTIME_DIR để tìm bus của user). */
function userSystemd(string $bin, array $args, int $timeout = 20): array
{
    global $HOME, $PATH;
    $uid = posix_getuid();
    $cmd = 'env HOME=' . escapeshellarg($HOME) . ' PATH=' . escapeshellarg($PATH) . ' LC_ALL=C'
        . ' XDG_RUNTIME_DIR=/run/user/' . $uid . ' DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/' . $uid . '/bus'
        . ' timeout ' . $timeout . ' ' . $bin . ' --user ' . implode(' ', array_map('escapeshellarg', $args)) . ' 2>&1';
    $out = [];
    exec($cmd, $out, $code);
    return ['ok' => $code === 0, 'code' => $code, 'out' => trim(implode("\n", $out))];
}

function userSystemdReady(): bool
{
    return is_dir('/run/user/' . posix_getuid() . '/systemd');
}

/** Trình quản lý gói theo file lock. */
function pkgManager(string $d): string
{
    foreach (['pnpm-lock.yaml' => 'pnpm', 'yarn.lock' => 'yarn', 'bun.lockb' => 'bun', 'bun.lock' => 'bun'] as $f => $m) {
        if (is_file("$d/$f") && binpath($m) !== null) {
            return $m;
        }
    }
    return 'npm';
}

/**
 * Tác vụ chạy được trong một thư mục: id => [label, cwd, argv, kind].
 * kind: server (có cổng), worker (chạy mãi), once (chạy xong tự thoát).
 */
function dirTasks(string $d, string $prefix = ''): array
{
    $t = [];
    if (is_file("$d/composer.json") && !is_dir("$d/vendor")) {
        $t[$prefix . 'composer-install'] = ['composer install', $d, ['composer', 'install', '--no-interaction'], 'once'];
    }
    if (is_file("$d/artisan")) {
        $t[$prefix . 'serve'] = ['php artisan serve', $d, ['php', 'artisan', 'serve'], 'server'];
        $t[$prefix . 'queue'] = ['php artisan queue:work', $d, ['php', 'artisan', 'queue:work', '--tries=3'], 'worker'];
        $t[$prefix . 'schedule'] = ['php artisan schedule:work', $d, ['php', 'artisan', 'schedule:work'], 'worker'];
        if (is_file("$d/config/horizon.php")) {
            $t[$prefix . 'horizon'] = ['php artisan horizon', $d, ['php', 'artisan', 'horizon'], 'worker'];
        }
        if (is_file("$d/config/reverb.php")) {
            $t[$prefix . 'reverb'] = ['php artisan reverb:start', $d, ['php', 'artisan', 'reverb:start'], 'server'];
        }
    }
    if (is_file("$d/package.json")) {
        $pkg = json_decode((string) @file_get_contents("$d/package.json"), true);
        $pm = pkgManager($d);
        if (!is_dir("$d/node_modules")) {
            $t[$prefix . 'npm-install'] = ["$pm install", $d, [$pm, 'install'], 'once'];
        }
        foreach (NPM_TASKS as $s) {
            if (isset($pkg['scripts'][$s]) && is_string($pkg['scripts'][$s])) {
                $argv = $pm === 'npm' ? ['npm', 'run', $s] : [$pm, 'run', $s];
                $kind = $s === 'build' ? 'once' : ($s === 'watch' ? 'worker' : 'server');
                $t[$prefix . 'npm-' . $s] = ["$pm run $s", $d, $argv, $kind, $pkg['scripts'][$s]];
            }
        }
    }
    return $t;
}

/** Tác vụ của một dự án (gồm cả các phần con của monorepo). */
function projectTasks(string $dir): array
{
    $t = dirTasks($dir);
    foreach (scandir($dir) ?: [] as $c) {
        if ($c[0] !== '.' && $c !== 'node_modules' && $c !== 'vendor' && is_dir("$dir/$c") && !is_link("$dir/$c")
            && (is_file("$dir/$c/artisan") || is_file("$dir/$c/package.json"))) {
            $t += dirTasks("$dir/$c", slug($c, 20) . '-');
        }
    }
    return $t;
}

/** Dự án hợp lệ theo đường dẫn (phải nằm trong danh sách dự án). */
function projectByPath(string $path): ?array
{
    foreach (projects()['items'] as $p) {
        if ($p['path'] === $path) {
            return $p;
        }
    }
    return null;
}

function taskUnit(array $p, string $task): string
{
    return 'dp-' . slug(($p['group'] ? $p['group'] . '-' : '') . $p['name'], 50) . '--' . slug($task, 36) . '.service';
}

function unitLog(string $unit): string
{
    return procsDir() . '/' . preg_replace('/\.service$/', '', $unit) . '.log';
}

/** PID trong cgroup của một user unit. */
function unitPids(string $unit): array
{
    $uid = posix_getuid();
    $f = "/sys/fs/cgroup/user.slice/user-$uid.slice/user@$uid.service/app.slice/$unit/cgroup.procs";
    return is_readable($f) ? array_map('intval', array_filter(explode("\n", (string) file_get_contents($f)))) : [];
}

/** Các dp-* unit đang có (chạy hoặc vừa lỗi). */
function procUnits(): array
{
    $r = userSystemd('systemctl', ['list-units', '--all', '--no-legend', '--plain', '--no-pager', 'dp-*.service']);
    $names = [];
    foreach (explode("\n", $r['out']) as $l) {
        if (preg_match('/^(dp-[a-z0-9-]+\.service)\s/', trim($l), $m) && !str_starts_with($m[1], 'dp-job-')) {
            $names[] = $m[1];
        }
    }
    $show = $names ? userSystemd('systemctl', array_merge(['show', '--no-pager', '-p', 'Id,Description,ActiveState,SubState,MainPID,ActiveEnterTimestamp,ExecMainStatus,Result'], $names)) : ['out' => ''];
    $ports = listeningPorts();
    $units = [];
    foreach (preg_split('/\n\n+/', $show['out']) ?: [] as $blk) {
        $u = [];
        foreach (explode("\n", $blk) as $l) {
            [$k, $v] = array_pad(explode('=', $l, 2), 2, '');
            $u[$k] = $v;
        }
        if (!isset($u['Id']) || !preg_match(RE_UNIT, $u['Id'])) {
            continue;
        }
        $pids = unitPids($u['Id']);
        $up = [];
        foreach ($pids as $pid) {
            foreach ($ports[$pid] ?? [] as $port) {
                $up[$port] = true;
            }
        }
        $meta = json_decode((string) @file_get_contents(procsDir() . '/' . preg_replace('/\.service$/', '.json', $u['Id'])), true) ?: [];
        $units[] = [
            'unit'    => $u['Id'],
            'title'   => preg_replace('/^Dev Portal: /', '', $u['Description'] ?? ''),
            'state'   => $u['ActiveState'] ?? '',
            'sub'     => $u['SubState'] ?? '',
            'result'  => $u['Result'] ?? '',
            'status'  => isset($u['ExecMainStatus']) ? (int) $u['ExecMainStatus'] : null,
            'pid'     => (int) ($u['MainPID'] ?? 0),
            'since'   => ($t = strtotime((string) preg_replace('/^\w+ /', '', $u['ActiveEnterTimestamp'] ?? ''))) ? $t : null,
            'procs'   => count($pids),
            'ports'   => array_keys($up),
            'path'    => $meta['path'] ?? null,
            'task'    => $meta['task'] ?? null,
            'cmd'     => $meta['cmd'] ?? null,
        ];
    }
    // tác vụ đã thoát (unit đã được dọn): vẫn hiện để xem log và mã thoát
    $live = array_column($units, 'unit');
    foreach (glob(procsDir() . '/dp-*.json') ?: [] as $mf) {
        $unit = basename($mf, '.json') . '.service';
        if (in_array($unit, $live, true) || !preg_match(RE_UNIT, $unit)) {
            continue;
        }
        $meta = json_decode((string) file_get_contents($mf), true) ?: [];
        $tail = procLog($unit, 400)['log'] ?? '';
        $units[] = [
            'unit' => $unit, 'title' => $meta['title'] ?? $meta['cmd'] ?? $unit, 'state' => 'inactive', 'sub' => 'dead',
            'result' => '', 'status' => preg_match('/\[exit:(\d+)\]\s*$/', $tail, $m) ? (int) $m[1] : null,
            'pid' => 0, 'since' => (int) @filemtime(unitLog($unit)), 'procs' => 0, 'ports' => [],
            'path' => $meta['path'] ?? null, 'task' => $meta['task'] ?? null, 'cmd' => $meta['cmd'] ?? null,
        ];
    }
    usort($units, static fn ($a, $b) => [$a['state'] !== 'active', $a['title']] <=> [$b['state'] !== 'active', $b['title']]);
    return $units;
}

/** Bỏ tác vụ đã dừng khỏi danh sách (xóa log + thông tin). */
function procForget(string $unit): array
{
    if (!preg_match(RE_UNIT, $unit)) {
        return ['ok' => false, 'out' => 'unit không hợp lệ'];
    }
    if (in_array(userSystemd('systemctl', ['is-active', $unit])['out'], ['active', 'activating'], true)) {
        return ['ok' => false, 'out' => 'tác vụ đang chạy: dừng trước'];
    }
    $base = procsDir() . '/' . preg_replace('/\.service$/', '', $unit);
    @unlink("$base.json");
    @unlink("$base.log");
    return ['ok' => true, 'out' => 'Đã xóa'];
}

/** Danh sách dự án kèm tác vụ (cho tab Cổng & tiến trình). */
function procsOverview(): array
{
    $running = [];
    $units = procUnits();
    foreach ($units as $u) {
        $running[$u['unit']] = $u;
    }
    $items = [];
    foreach (projects()['items'] as $p) {
        $tasks = [];
        foreach (projectTasks($p['path']) as $id => $t) {
            $unit = taskUnit($p, $id);
            $tasks[] = ['id' => $id, 'label' => $t[0], 'kind' => $t[3], 'script' => $t[4] ?? null,
                        'cwd' => $t[1] === $p['path'] ? '' : basename($t[1]), 'unit' => $unit,
                        'state' => $running[$unit]['state'] ?? null];
        }
        if ($tasks) {
            $items[] = ['name' => $p['name'], 'group' => $p['group'], 'path' => $p['path'], 'label' => $p['label'], 'tasks' => $tasks];
        }
    }
    return ['ok' => true, 'ready' => userSystemdReady(), 'units' => $units, 'projects' => $items];
}

function procStart(string $path, string $task): array
{
    global $HOME, $PATH;
    $p = projectByPath($path);
    if ($p === null) {
        return ['ok' => false, 'out' => 'dự án không hợp lệ'];
    }
    $tasks = projectTasks($p['path']);
    if (!isset($tasks[$task])) {
        return ['ok' => false, 'out' => 'tác vụ không hợp lệ'];
    }
    [$label, $cwd, $argv] = $tasks[$task];
    $unit = taskUnit($p, $task);
    // unit cũ đã dừng/lỗi: dọn để dùng lại tên
    userSystemd('systemctl', ['reset-failed', $unit]);
    $state = userSystemd('systemctl', ['is-active', $unit])['out'];
    if (in_array($state, ['active', 'activating', 'deactivating'], true)) {
        return ['ok' => false, 'out' => "$label đang chạy rồi"];
    }
    $log = unitLog($unit);
    file_put_contents($log, '▶ ' . date('Y-m-d H:i:s') . "  $cwd\$ " . implode(' ', $argv) . "\n");
    @chmod($log, 0600);
    file_put_contents(procsDir() . '/' . preg_replace('/\.service$/', '.json', $unit),
        json_encode(['path' => $p['path'], 'task' => $task, 'cmd' => $label, 'cwd' => $cwd,
                     'title' => ($p['group'] ? $p['group'] . '/' : '') . $p['name'] . ' · ' . $label], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    $r = userSystemd('systemd-run', array_merge([
        '--collect', '--quiet', '--unit=' . $unit,
        '--description=Dev Portal: ' . ($p['group'] ? $p['group'] . '/' : '') . $p['name'] . ' · ' . $label,
        '--working-directory=' . $cwd,
        '--setenv=HOME=' . $HOME, '--setenv=PATH=' . $PATH, '--setenv=NO_COLOR=1', '--setenv=FORCE_COLOR=0',
        '--setenv=BROWSER=none',
        '--property=StandardOutput=append:' . $log, '--property=StandardError=append:' . $log,
        '--property=KillMode=control-group', '--property=TimeoutStopSec=10',
        '--', '/bin/sh', '-c', '"$@"; rc=$?; echo; echo "[exit:$rc]"; exit $rc', 'sh',
    ], $argv));
    return $r['ok'] ? ['ok' => true, 'unit' => $unit, 'out' => "Đã chạy $label"] : ['ok' => false, 'out' => $r['out'] ?: 'systemd-run lỗi'];
}

function procStop(string $unit): array
{
    if (!preg_match(RE_UNIT, $unit)) {
        return ['ok' => false, 'out' => 'unit không hợp lệ'];
    }
    $r = userSystemd('systemctl', ['stop', $unit], 30);
    userSystemd('systemctl', ['reset-failed', $unit]);
    return $r['ok'] ? ['ok' => true, 'out' => 'Đã dừng'] : $r;
}

/** Đuôi log của tác vụ (bỏ mã màu ANSI). */
function procLog(string $unit, int $bytes = 60000): array
{
    if (!preg_match(RE_UNIT, $unit)) {
        return ['ok' => false, 'error' => 'unit không hợp lệ'];
    }
    $f = unitLog($unit);
    if (!is_file($f)) {
        return ['ok' => true, 'log' => '', 'size' => 0];
    }
    $size = (int) filesize($f);
    $fh = fopen($f, 'rb');
    if ($size > $bytes) {
        fseek($fh, -$bytes, SEEK_END);
    }
    $txt = (string) stream_get_contents($fh);
    fclose($fh);
    if ($size > PROC_LOG_MAX) {
        // log quá lớn: chỉ giữ đoạn cuối (tác vụ vẫn ghi tiếp được vì mở ở chế độ append)
        file_put_contents($f, $txt);
    }
    $txt = (string) preg_replace('/\e\[[0-9;?]*[A-Za-z]|\e\][^\a]*\a|\r(?!\n)/', '', $txt);
    if ($size > $bytes) {
        $txt = substr($txt, (int) strpos($txt, "\n") + 1);
    }
    return ['ok' => true, 'log' => mb_scrub($txt, 'UTF-8'), 'size' => $size];
}

/* ---------- Cổng đang nghe (gộp check-ports.sh / cleanup-ports.sh) ---------- */

const PORT_HINTS = [
    22 => 'SSH', 53 => 'DNS', 80 => 'HTTP', 443 => 'HTTPS', 3000 => 'Dev web (Next/Node)', 3001 => 'Dev web',
    4200 => 'Angular', 4321 => 'Astro', 5000 => 'Flask / dev app', 5173 => 'Vite', 5174 => 'Vite', 6001 => 'WebSocket',
    8000 => 'artisan serve / dev backend', 8080 => 'Web/App server', 8081 => 'Web/App server', 8025 => 'Mailpit',
    1025 => 'SMTP (Mailpit)', 3306 => 'MySQL', 33060 => 'MySQL X', 5432 => 'PostgreSQL', 6379 => 'Redis',
    9000 => 'PHP-FPM / dev', 9229 => 'Node inspector', 11211 => 'Memcached', 27017 => 'MongoDB', 9003 => 'Xdebug',
    8888 => 'Reverb/Jupyter', 24678 => 'Vite HMR',
];

/** Nhóm của tiến trình: giống detect_category trong cleanup-ports.sh, thêm dev/dịch vụ. */
function procCategory(string $cg, string $comm, string $cmd): string
{
    if (preg_match('/app\.slice\/dp-[a-z0-9-]+\.service/', $cg)) {
        return 'task';
    }
    if (preg_match('/docker-proxy|containerd|dockerd/i', "$comm $cmd")) {
        return 'docker';
    }
    if (preg_match('/vscode-server|\.cursor-server|code-server|windsurf/i', $cmd)) {
        return 'editor';
    }
    // dịch vụ systemd (hệ thống hoặc user unit tự cài): dừng bằng systemctl, không kill
    if (preg_match('/^\/system\.slice\//', $cg) || $cg === '/init.scope' || preg_match('/\.service$/', $cg)) {
        return 'service';
    }
    if (preg_match('/^(systemd|init|dbus|snapd|wsl)/', $comm)) {
        return 'system';
    }
    return 'other';
}

/** Mọi cổng TCP đang nghe với thông tin tiến trình. */
function portsDetail(): array
{
    $uid = posix_getuid();
    $self = getmypid();
    $paths = [];
    foreach (projects()['items'] as $p) {
        $paths[realpath($p['path']) ?: $p['path']] = ($p['group'] ? $p['group'] . '/' : '') . $p['name'];
    }
    $rows = [];
    foreach (explode("\n", sh('ss -ltnpH')) as $l) {
        $f = preg_split('/\s+/', trim($l)) ?: [];
        if (count($f) < 4) {
            continue;
        }
        if (!preg_match('/^(.*):(\d+)$/', $f[3], $m)) {
            continue;
        }
        [$addr, $port] = [trim($m[1], '[]'), (int) $m[2]];
        $addr = preg_replace('/%.*$/', '', $addr);
        preg_match_all('/\("([^"]*)",pid=(\d+)/', $l, $pm, PREG_SET_ORDER);
        $pids = [];
        foreach ($pm as [, $comm, $pid]) {
            $pids[(int) $pid] = $comm;
        }
        $pid = $pids ? array_key_first($pids) : null;
        $info = ['comm' => $pid ? $pids[$pid] : null, 'exe' => null, 'cwd' => null, 'cmd' => null, 'user' => null,
                 'own' => false, 'cg' => '', 'unit' => null];
        if ($pid && is_dir("/proc/$pid")) {
            $info['exe'] = @readlink("/proc/$pid/exe") ?: null;
            $info['cwd'] = @readlink("/proc/$pid/cwd") ?: null;
            $info['cmd'] = trim(str_replace("\0", ' ', (string) @file_get_contents("/proc/$pid/cmdline")));
            $st = (string) @file_get_contents("/proc/$pid/status");
            $puid = preg_match('/^Uid:\s+(\d+)/m', $st, $um) ? (int) $um[1] : -1;
            $info['user'] = $puid >= 0 ? (posix_getpwuid($puid)['name'] ?? (string) $puid) : null;
            $info['own'] = $puid === $uid;
            $cg = (string) @file_get_contents("/proc/$pid/cgroup");
            $info['cg'] = preg_match('/^0::(\S*)/m', $cg, $cm) ? $cm[1] : '';
            if (preg_match('/([A-Za-z0-9@._-]+\.service)$/', $info['cg'], $sm)) {
                $info['unit'] = $sm[1];
            }
        }
        $cat = $pid ? procCategory($info['cg'], (string) $info['comm'], (string) $info['cmd']) : 'unknown';
        $project = null;
        foreach ($paths as $pp => $pn) {
            if ($info['cwd'] && ($info['cwd'] === $pp || str_starts_with($info['cwd'], $pp . '/'))) {
                $project = $pn;
                break;
            }
        }
        if ($project !== null && $cat === 'other') {
            $cat = 'dev';
        }
        $scope = in_array($addr, ['127.0.0.1', '::1'], true) || str_starts_with($addr, '127.') ? 'local'
            : (in_array($addr, ['0.0.0.0', '*', '::'], true) ? 'all' : 'specific');
        // chỉ cho kill tiến trình của chính user, không phải dịch vụ systemd, không phải php-fpm đang phục vụ trang này
        $killable = $pid && $info['own'] && $pid !== $self && in_array($cat, ['dev', 'other', 'editor'], true);
        $rows[] = [
            'addr' => $addr, 'port' => $port, 'scope' => $scope, 'hint' => PORT_HINTS[$port] ?? null,
            'pid' => $pid, 'pids' => array_keys($pids), 'comm' => $info['comm'], 'user' => $info['user'],
            'exe' => $info['exe'], 'cwd' => $info['cwd'], 'cmd' => $info['cmd'] !== null ? mb_strimwidth($info['cmd'], 0, 300, '…') : null,
            'cat' => $cat, 'unit' => $info['unit'], 'project' => $project, 'killable' => $killable,
        ];
    }
    usort($rows, static fn ($a, $b) => [$a['port'], $a['addr']] <=> [$b['port'], $b['addr']]);
    // gộp IPv4 + IPv6 của cùng tiến trình/cổng
    $out = [];
    foreach ($rows as $r) {
        $k = $r['port'] . '|' . ($r['pid'] ?? $r['comm']);
        if (isset($out[$k])) {
            $out[$k]['addrs'][] = $r['addr'];
            if ($r['scope'] === 'all' || ($r['scope'] === 'specific' && $out[$k]['scope'] === 'local')) {
                $out[$k]['scope'] = $r['scope'];
            }
            continue;
        }
        $r['addrs'] = [$r['addr']];
        unset($r['addr']);
        $out[$k] = $r;
    }
    return ['ok' => true, 'root' => posix_getuid() === 0, 'items' => array_values($out)];
}

/** Kill tiến trình đang giữ cổng (chỉ của user, đúng pid đang nghe cổng đó). */
function portKill(int $port, int $pid, string $sig): array
{
    if (!in_array($sig, ['TERM', 'KILL'], true)) {
        return ['ok' => false, 'out' => 'tín hiệu không hợp lệ'];
    }
    foreach (portsDetail()['items'] as $r) {
        if ($r['port'] === $port && in_array($pid, $r['pids'], true)) {
            if (!$r['killable']) {
                return ['ok' => false, 'out' => $r['cat'] === 'task'
                    ? 'Đây là tác vụ do portal chạy: dùng nút Dừng của tác vụ.'
                    : 'Không được kill tiến trình này (của user khác hoặc dịch vụ hệ thống: dùng tab Dịch vụ).'];
            }
            if (!posix_kill($pid, $sig === 'KILL' ? 9 : 15)) {
                return ['ok' => false, 'out' => 'kill lỗi: ' . posix_strerror(posix_get_last_error())];
            }
            if ($sig === 'TERM') {
                for ($i = 0; $i < 15 && is_dir("/proc/$pid"); $i++) {
                    usleep(100000);
                }
            }
            $alive = is_dir("/proc/$pid") && !str_contains((string) @file_get_contents("/proc/$pid/stat"), ') Z ');
            return ['ok' => true, 'alive' => $alive,
                    'out' => $alive ? "Đã gửi SIG$sig cho $pid, tiến trình vẫn chạy (thử Kill -9)" : "Đã dừng tiến trình $pid (cổng $port)"];
        }
    }
    return ['ok' => false, 'out' => 'cổng/tiến trình không còn (tải lại)'];
}

/**
 * Job nền chạy bằng systemd user unit (không bị giết khi tiến trình gọi kết thúc, vd. collector
 * là service oneshot). Log và mã thoát giống startUserJob nên xem được bằng ?part=job.
 */
function startUserUnitJob(string $title, string $script): ?string
{
    global $HOME, $PATH;
    $id = 'u-' . bin2hex(random_bytes(6));
    $log = userJobsDir() . "/$id.log";
    file_put_contents($log, "▶ $title\n");
    $inner = "( set -e\n" . $script . "\n)\nrc=\$?\necho \"[exit:\$rc]\"";
    $r = userSystemd('systemd-run', ['--collect', '--quiet', '--unit=dp-job-' . substr($id, 2) . '.service',
        '--description=Dev Portal job: ' . $title, '--working-directory=' . $HOME,
        '--setenv=HOME=' . $HOME, '--setenv=PATH=' . $PATH,
        '--property=StandardOutput=append:' . $log, '--property=StandardError=append:' . $log,
        '--', '/bin/bash', '-c', $inner]);
    return $r['ok'] ? $id : null;
}
