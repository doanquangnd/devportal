<?php
declare(strict_types=1);

/* VPS Portal: test không cần VPS thật (ssh giả chạy vpsctl của repo ngay tại máy).
 * Chạy: php vps/dashboard/tests/unit.php */

$tmp = sys_get_temp_dir() . '/vpsportal-test-' . bin2hex(random_bytes(4));
mkdir($tmp, 0700, true);
putenv("VPSPORTAL_DATA=$tmp");
putenv('VPSPORTAL_SSH=' . __DIR__ . '/fake-ssh');
define('VPSPORTAL', 1);
define('VPSPORTAL_TEST', 1);
require __DIR__ . '/../lib/bootstrap.php';
require __DIR__ . '/../lib/transport.php';

$pass = $fail = 0;
function check(string $name, bool $ok, string $detail = ''): void
{
    global $pass, $fail;
    $ok ? $pass++ : $fail++;
    echo ($ok ? '  ✔ ' : '  ✘ ') . $name . ($ok || $detail === '' ? '' : " → $detail") . "\n";
}

echo "▶ Kiểm tra dữ liệu server\n";
[$s, $e] = serverValidate(['name' => 'Lab 2GB', 'host' => '103.97.1.2', 'port' => 2018]);
check('tên → mã server, user mặc định panel', $e === null && $s['id'] === 'lab-2gb' && $s['user'] === 'panel' && $s['port'] === 2018, (string) $e);
check('host là tên miền', serverValidate(['name' => 'a', 'host' => 'vps.example.com'])[1] === null);
check('host IPv6', serverValidate(['name' => 'a', 'host' => '2001:db8::1'])[1] === null);
foreach (['a;rm -rf /', '-oProxyCommand=x', 'a b', '', 'x..y'] as $bad) {
    check("chặn host: $bad", serverValidate(['name' => 'a', 'host' => $bad])[1] !== null);
}
check('chặn user lạ', serverValidate(['name' => 'a', 'host' => 'h', 'user' => '-oX'])[1] !== null);
check('chặn cổng 0', serverValidate(['name' => 'a', 'host' => 'h', 'port' => 0])[1] !== null);
check('chặn mã server lạ', serverValidate(['id' => '../x', 'host' => 'h'])[1] !== null);

echo "▶ Lưu danh sách server\n";
check('lưu', serverSave($s) && server('lab-2gb')['host'] === '103.97.1.2');
check('file servers.json quyền 600', (fileperms("$tmp/servers.json") & 0777) === 0600);
serverSave(['id' => 'b', 'name' => 'B', 'host' => 'h', 'port' => 22, 'user' => 'panel']);
check('xóa một server, giữ server khác', serverDelete('b') && server('b') === null && server('lab-2gb') !== null);

echo "▶ Lệnh từ xa (chống chèn lệnh)\n";
$rc = remoteCommand(['status', "x'; rm -rf / #", '$(id)']);
check('mỗi tham số được trích dẫn', $rc === "'sudo' '-n' '/usr/local/bin/vpsctl' 'status' 'x'\\''; rm -rf / #' '\$(id)'", $rc);
$thrown = false;
try { remoteCommand(["a\0b"]); } catch (InvalidArgumentException) { $thrown = true; }
check('chặn byte NUL', $thrown);
$o = implode(' ', sshOpts($s));
check('ssh: BatchMode, key riêng, known_hosts riêng, bỏ ~/.ssh/config',
    str_contains($o, 'BatchMode=yes') && str_contains($o, "-i $tmp/id_ed25519") && str_contains($o, "UserKnownHostsFile=$tmp/known_hosts") && str_contains($o, '-F /dev/null'));

echo "▶ Gọi vpsctl qua ssh (giả)\n";
$r = vpsctl($s, ['ping']);
check('chưa có key → báo rõ', !$r['ok'] && str_contains($r['error'], 'chưa có key'));
check('tạo key ed25519', ($pub = sshEnsureKey()) !== null && str_starts_with($pub, 'ssh-ed25519 ') && (fileperms("$tmp/id_ed25519") & 0777) === 0600);
$log = "$tmp/ssh.log";
putenv("FAKE_SSH_LOG=$log");
$r = vpsctl($s, ['ping']);
check('ping', $r['ok'] && isset($r['pong'], $r['_ms']), json_encode($r));
check('lệnh đi qua ControlMaster=no + "--"', str_contains((string) file_get_contents($log), 'ControlMaster=no') && str_contains((string) file_get_contents($log), ' -- '));
$r = vpsctl($s, ['status'], 30);
check('status: đủ các phần', $r['ok'] && isset($r['os'], $r['mem'], $r['disks'], $r['services'], $r['ports'], $r['versions'], $r['security']), substr(json_encode($r), 0, 300));
check('status: RAM hợp lý', ($r['mem']['total'] ?? 0) > 0 && $r['mem']['used'] <= $r['mem']['total']);
$r = vpsctl($s, ['khong-co']);
check('lệnh lạ: vpsctl từ chối, kết nối vẫn ổn', !$r['ok'] && ($r['error'] ?? '') === 'lệnh không hợp lệ' && !isset($r['conn']), json_encode($r));
$r = vpsctl($s, ['status; id']);
check('chèn "; id" thành một tham số → bị từ chối', !$r['ok'] && ($r['error'] ?? '') === 'lệnh không hợp lệ', json_encode($r));

putenv('FAKE_SSH_MODE=denied');
$r = vpsctl($s, ['ping']);
check('key bị từ chối → gợi ý chạy install-remote.sh', !$r['ok'] && $r['conn'] === false && str_contains($r['error'], 'install-remote.sh'), json_encode($r));
putenv('FAKE_SSH_MODE=refused');
$r = vpsctl($s, ['ping']);
check('cổng đóng → báo sai cổng', !$r['ok'] && str_contains($r['error'], 'sai cổng'), json_encode($r));
putenv('FAKE_SSH_MODE=ok');

echo "▶ Giai đoạn 1: kiểm kê, dịch vụ, job (qua ssh giả)\n";
$r = vpsctl($s, ['inventory'], 60);
check('inventory: đủ các phần', $r['ok'] && isset($r['nginx'], $r['supervisor'], $r['units'], $r['mysql'], $r['cron'], $r['certs'], $r['users'], $r['panel']), substr(json_encode($r), 0, 200));
$r = vpsctl($s, ['svc', 'kill', 'nginx']);
check('svc: hành động lạ bị từ chối', !$r['ok'] && str_contains($r['error'], 'dùng: svc'));
$r = vpsctl($s, ['svc', 'stop', 'sshd.service']);
check('svc: unit ngoài danh sách bị từ chối', !$r['ok'] && str_contains($r['error'], 'không nằm trong danh sách'));
$r = vpsctl($s, ['job-start', 'php-install', '5.6']);
check('job-start: phiên bản PHP lạ bị từ chối', !$r['ok'] && str_contains($r['error'], 'phiên bản PHP'));
$r = vpsctl($s, ['logs', 'file', '/etc/shadow']);
check('logs: không đọc file tùy ý', !$r['ok'] && $r['error'] === 'log không hợp lệ');
$st = "$tmp/vstate";
mkdir("$st/jobs", 0700, true);
$jid = '20261211-120000-abcd';
file_put_contents("$st/jobs/$jid.json", json_encode(['id' => $jid, 'kind' => 'redis-install', 'params' => [], 'title' => 'Cài Redis', 'start' => 1]));
file_put_contents("$st/jobs/$jid.log", "▶ bước 1\n✔ Xong\n");
file_put_contents("$st/jobs/$jid.exit", '0');
putenv("VPSCTL_STATE=$st");
$r = vpsctl($s, ['job-status', $jid, '0']);
check('job-status: đọc log + trạng thái xong', $r['ok'] && $r['state'] === 'done' && str_contains($r['text'], 'Xong') && $r['offset'] === strlen("▶ bước 1\n✔ Xong\n"), json_encode($r));
$r = vpsctl($s, ['jobs']);
check('jobs: liệt kê', $r['ok'] && ($r['jobs'][0]['id'] ?? '') === $jid);
putenv('VPSCTL_STATE');
$agent = escapeshellarg(__DIR__ . '/../../agent/vpsctl');
$dry = (string) shell_exec("VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-abcd php-install 8.3 2>&1");
check('dry-run cài PHP: giữ cấu hình cũ (confold), không Apache, pool ondemand',
    str_contains($dry, 'force-confold') && str_contains($dry, 'php8.3-fpm') && !preg_match('/^\$ apt-get install.*apache/mi', $dry) && str_contains($dry, 'pm = ondemand'), $dry);
$dry = (string) shell_exec("VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-abcd mysql-tune 2>&1");
check('dry-run MySQL: chỉ ghi file, không restart', str_contains($dry, 'zz-vpsportal.cnf') && !str_contains($dry, 'systemctl restart'), $dry);
check('RE_ARG chặn khoảng trắng / dấu chấm phẩy', !preg_match(RE_ARG, 'a b') && !preg_match(RE_ARG, 'a;b') && preg_match(RE_ARG, 'php8.3-fpm.service') === 1);

echo "▶ Hết giờ\n";
$t = mono();
[$code] = runArgv(['sleep', '5'], 1);
check("runArgv dừng sau 1 giây (mã 124)", $code === 124 && mono() - $t < 2.5, $code . " " . round(mono() - $t, 2));
$t = mono();
[$code] = runDetached(['sleep', '5'], 1);
check("runDetached dừng sau 1 giây", $code === 124 && mono() - $t < 2.5, $code . " " . round(mono() - $t, 2));
[$code, $err] = runDetached(['sh', '-c', 'echo loi >&2; exit 3'], 5);
check('runDetached lấy stderr + mã thoát', $code === 3 && trim($err) === 'loi', "$code $err");

echo "▶ Cache trạng thái\n";
cachePut('lab-2gb', ['time' => 1, 'os' => ['hostname' => 'h']]);
check('đọc lại cache', (cacheGet('lab-2gb')['os']['hostname'] ?? '') === 'h');

echo "▶ Script agent\n";
foreach (['bootstrap.sh', 'install-remote.sh'] as $f) {
    exec('bash -n ' . escapeshellarg(__DIR__ . "/../../agent/$f") . ' 2>&1', $o2, $c2);
    check("bash -n $f", $c2 === 0, implode("\n", $o2));
}
exec('python3 -m py_compile ' . escapeshellarg(__DIR__ . '/../../agent/vpsctl') . ' 2>&1', $o3, $c3);
check('vpsctl biên dịch được', $c3 === 0, implode("\n", $o3));
@exec('rm -rf ' . escapeshellarg(__DIR__ . '/../../agent/__pycache__'));

exec('rm -rf ' . escapeshellarg($tmp));
echo "\nKết quả: $pass đạt, $fail lỗi\n";
exit($fail ? 1 : 0);
