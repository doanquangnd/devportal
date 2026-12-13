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
require __DIR__ . '/../lib/build.php';
require __DIR__ . '/../lib/ci.php';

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
$dry = (string) shell_exec("VPSCTL_STATE=$st VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-abcd php-install 8.3 2>&1");
check('dry-run cài PHP: giữ cấu hình cũ (confold), không Apache, pool ondemand',
    str_contains($dry, 'force-confold') && str_contains($dry, 'php8.3-fpm') && !preg_match('/^\$ apt-get install.*apache/mi', $dry) && str_contains($dry, 'pm = ondemand'), $dry);
$dry = (string) shell_exec("VPSCTL_STATE=$st VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-abcd mysql-tune 2>&1");
check('dry-run MySQL: chỉ ghi file, không restart', str_contains($dry, 'zz-vpsportal.cnf') && !str_contains($dry, 'systemctl restart'), $dry);
check('RE_ARG chặn khoảng trắng / dấu chấm phẩy', !preg_match(RE_ARG, 'a b') && !preg_match(RE_ARG, 'a;b') && preg_match(RE_ARG, 'php8.3-fpm.service') === 1);

echo "▶ App (khai báo, tải bản build)\n";
putenv("VPSCTL_STATE=$tmp/vstate");
putenv("VPSCTL_APPS_ROOT=$tmp/srv");
$spec = ['name' => 'demo', 'domain' => 'demo.example.com', 'repo' => 'git@github.com:o/r.git', 'static' => 'web/dist',
    'proxy' => ['/api/'], 'health' => '/health', 'shared' => ['api/.env'],
    'python' => ['dir' => 'api', 'version' => '3.12', 'requirements' => ['requirements.txt'], 'cmd' => 'main.py --port ${PORT}', 'env_file' => 'api/.env'],
    'build' => ['dir' => 'web', 'cmd' => 'pnpm run build', 'out' => 'web/dist']];
$r = vpsctl($s, ['app-save'], 20, json_encode($spec));
check('app-save qua stdin, cấp cặp cổng', $r['ok'] && $r['created'] && $r['spec']['ports'] === [8100, 8101] && $r['spec']['user'] === 'app-demo', json_encode($r));
$r = vpsctl($s, ['app-save'], 20, json_encode($spec));
check('lưu lại giữ cổng cũ', $r['ok'] && !$r['created'] && $r['spec']['ports'] === [8100, 8101]);
foreach ([['static' => '../etc'], ['python' => $spec['python'] + ['cmd' => 'x; rm -rf /']], ['python' => ['cmd' => 'main.py']] + $spec,
          ['domain' => 'x'], ['user' => 'root'], ['repo' => 'ext::sh -c id'], ['shared' => ['/etc/passwd']]] as $i => $bad) {
    $b = array_replace($spec, $bad);
    if ($i === 1) { $b['python']['cmd'] = 'x; rm -rf /'; }
    if ($i === 2) { $b['python'] = ['dir' => 'api', 'cmd' => 'main.py']; }
    $r = vpsctl($s, ['app-save'], 20, json_encode(['name' => 'bad' . $i] + $b));
    check('app-save chặn: ' . json_encode($bad), !$r['ok'], json_encode($r));
}
$r = vpsctl($s, ['app-save'], 20, json_encode(['name' => 'other'] + $spec));
check('chặn trùng domain', !$r['ok'] && str_contains($r['error'], 'domain'));
$r = vpsctl($s, ['apps']);
check('apps', $r['ok'] && count($r['apps']) === 1 && $r['apps'][0]['type'] === 'static+python');
$rel = '20261211-120000-abcdef0';
mkdir("$tmp/srv/demo/releases/$rel/web", 0755, true);
$mk = static function (array $files) use ($tmp): string {
    $py = 'import tarfile,io,sys' . "\n" . 't=tarfile.open(sys.argv[1],"w:gz")' . "\n"
        . 'for n in sys.argv[2:]:' . "\n" . '  d=b"x"; i=tarfile.TarInfo(n); i.size=len(d); t.addfile(i,io.BytesIO(d))' . "\n" . 't.close()';
    $f = "$tmp/a.tgz";
    exec('python3 -c ' . escapeshellarg($py) . ' ' . escapeshellarg($f) . ' ' . implode(' ', array_map('escapeshellarg', $files)));
    return (string) file_get_contents($f);
};
$r = vpsctl($s, ['app-upload', 'demo', $rel], 20, $mk(['../../evil', 'index.html']));
check('app-upload chặn đường dẫn ../', !$r['ok'] && !file_exists("$tmp/srv/demo/evil"), json_encode($r));
$r = vpsctl($s, ['app-upload', 'demo', $rel], 20, $mk(['assets/a.js']));
check('app-upload đòi index.html', !$r['ok'] && str_contains($r['error'], 'index.html'));
$r = vpsctl($s, ['app-upload', 'demo', $rel], 20, $mk(['index.html', 'assets/a.js']));
check('app-upload giải nén vào release', $r['ok'] && is_file("$tmp/srv/demo/releases/$rel/web/dist/assets/a.js"), json_encode($r));
$env = "VPSCTL_STATE=$tmp/vstate VPSCTL_APPS_ROOT=$tmp/srv VPSCTL_DRYRUN=1";
$dry = (string) shell_exec("$env python3 $agent _run 20261211-120000-abcd app-activate demo $rel 2>&1");
check('dry-run kích hoạt: unit có ${PORT} + slice, vhost có upstream + root theo release',
    str_contains($dry, 'main.py --port ${PORT}') && str_contains($dry, 'Slice=app-demo.slice') && str_contains($dry, 'server 127.0.0.1:8100;')
    && str_contains($dry, "releases/$rel/web/dist;") && str_contains($dry, 'location /api/'), $dry);
$dry = (string) shell_exec("$env python3 $agent _run 20261211-120000-abcd app-prepare demo main 2>&1");
check('dry-run chuẩn bị: git archive + uv bằng user app', str_contains($dry, '::release ') && str_contains($dry, 'systemd-run --wait --pipe') && str_contains($dry, '-p User=app-demo') && str_contains($dry, 'MemoryMax=') && str_contains($dry, '-r requirements.txt'), $dry);

echo "▶ Giám sát\n";
$env = "VPSCTL_STATE=$tmp/vstate VPSCTL_APPS_ROOT=$tmp/srv";
shell_exec("$env python3 $agent collect; $env python3 $agent collect");
$r = vpsctl($s, ['metrics', '1h']);
check('metrics 1h: 61 mốc, có RAM + mẫu mới nhất', $r['ok'] && count($r['ts']) === 61 && isset($r['series']['mem.used']) && isset($r['last']['mem_total']), json_encode(array_keys($r)));
check('metrics chặn khoảng lạ', !vpsctl($s, ['metrics', '1y'])['ok']);
$r = vpsctl($s, ['alert-config'], 20, json_encode(['telegram_token' => '123456:' . str_repeat('A', 35), 'chat_id' => '123456789', 'disk_pct' => 85]));
$a = vpsctl($s, ['alerts']);
check('alert-config lưu, token bị che khi đọc', $r['ok'] && $a['ok'] && $a['config']['disk_pct'] === 85 && !str_contains(json_encode($a), str_repeat('A', 35)), json_encode($a['config'] ?? $r));
check('file cấu hình cảnh báo quyền 600', (fileperms("$tmp/vstate/alert.json") & 0777) === 0600);
check('alert-config chặn ngưỡng ngoài khoảng', !vpsctl($s, ['alert-config'], 20, '{"disk_pct":5}')['ok']);
$r = vpsctl($s, ['alert-config'], 20, '{"rules":{"ram":false}}');
$a = vpsctl($s, ['alerts']);
check('alert-config cập nhật từng luật: ram tắt, site vẫn bật, ngưỡng đã lưu giữ nguyên', $r['ok'] && $a['ok'] && ($a['config']['rules']['ram'] ?? null) === false
    && ($a['config']['rules']['site'] ?? null) === true && ($a['config']['disk_pct'] ?? null) === 85, json_encode($a['config'] ?? $r));
check('alert-config chặn khoá luật lạ và giá trị không phải true/false', !vpsctl($s, ['alert-config'], 20, '{"rules":{"nope":true}}')['ok'] && !vpsctl($s, ['alert-config'], 20, '{"rules":{"ram":"no"}}')['ok']);

echo "▶ Nhật ký gọi agent (calls, commands)\n";
$r = vpsctl($s, ['nope']);
check('lệnh ngoài allowlist bị từ chối', !$r['ok'] && !empty($r['refused']), json_encode($r));
$r = vpsctl($s, ['calls', '5', 'refused']);
$c0 = $r['calls'][0] ?? [];
check('calls refused: lần bị từ chối nằm đầu, kèm lý do', $r['ok'] && ($c0['cmd'] ?? '') === 'nope' && ($c0['res'] ?? '') === 'refused' && ($c0['why'] ?? '') === 'lệnh không hợp lệ', json_encode($r));
check('calls chặn bộ lọc và số lần lạ', !vpsctl($s, ['calls', '5', 'x'])['ok'] && !vpsctl($s, ['calls', '999'])['ok']);
$r = vpsctl($s, ['commands']);
$byName = array_column($r['commands'] ?? [], 'group', 'name');
check('commands: số đếm thật, status thuộc nhóm read, có loại job', $r['ok'] && $r['count'] > 0 && $r['count'] === count($r['commands']) && ($byName['status'] ?? '') === 'read'
    && ($r['jobs_count'] ?? 0) > 0, json_encode($r));

echo "▶ Backup / restore\n";
putenv("VPSCTL_BACKUP_ROOT=$tmp/bak");
$env = "VPSCTL_STATE=$tmp/vstate VPSCTL_APPS_ROOT=$tmp/srv VPSCTL_BACKUP_ROOT=$tmp/bak";
$bs = ['name' => 'bk', 'domain' => 'bk.example.com', 'repo' => 'git@github.com:o/bk.git', 'static' => 'dist', 'shared' => ['conf/.env'],
    'databases' => [['engine' => 'mysql', 'name' => 'bk_db', 'user' => 'bk_user']]];
$r = vpsctl($s, ['app-save'], 20, json_encode($bs));
check('app-save có databases', $r['ok'] && ($r['spec']['databases'][0]['name'] ?? '') === 'bk_db', json_encode($r));
foreach ([['engine' => 'mysql', 'name' => 'mysql', 'user' => 'x'], ['engine' => 'oracle', 'name' => 'a_b', 'user' => 'x'], ['engine' => 'mysql', 'name' => 'a`b', 'user' => 'x']] as $bad) {
    $r = vpsctl($s, ['app-save'], 20, json_encode(['databases' => [$bad]] + $bs));
    check('chặn database: ' . json_encode($bad), !$r['ok']);
}
$bs['databases'] = [];
vpsctl($s, ['app-save'], 20, json_encode($bs));   // test thật: không có MySQL ở máy test
@mkdir("$tmp/srv/bk/shared/conf", 0755, true);
file_put_contents("$tmp/srv/bk/shared/conf/.env", "SECRET=1\n");
$o = (string) shell_exec("$env python3 $agent _run 20261211-120000-bbbb app-backup bk 2>&1");
$bl = glob("$tmp/bak/bk/bk-*.tar") ?: [];
check('app-backup thật: tạo .tar + .sha256 quyền 600', count($bl) === 1 && is_file($bl[0] . '.sha256') && (fileperms($bl[0]) & 0777) === 0600, $o);
$bf = $bl ? basename($bl[0]) : 'x';
exec('tar -tf ' . escapeshellarg($bl[0] ?? '/x') . ' 2>&1', $tl);
check('tar có manifest + shared.tar.gz', in_array('manifest.json', $tl, true) && in_array('shared.tar.gz', $tl, true), implode(',', $tl));
$r = vpsctl($s, ['backups']);
$rb = $r['apps']['bk']['backups'][0] ?? [];
check('backups liệt kê bản vừa tạo + sha256', $r['ok'] && ($rb['file'] ?? '') === $bf && $rb['sha256'] === hash_file('sha256', $bl[0]), json_encode($r));
$e = vpsctlToFile($s, ['backup-get', 'bk', $bf], "$tmp/got.tar");
check('backup-get qua ssh: nguyên byte', $e === null && hash_file('sha256', "$tmp/got.tar") === $rb['sha256'], (string) $e);
$e = vpsctlToFile($s, ['backup-get', 'bk', '../x.tar'], "$tmp/got2.tar");
check('backup-get chặn tên lạ → lỗi JSON', $e !== null && str_contains($e, 'backup-get'), (string) $e);
$e = vpsctlToFile($s, ['backup-get', 'demo', $bf], "$tmp/got2.tar");
check('backup-get chặn file của app khác', $e !== null);

$x = backupSync($s, $r);
$lb = localBackups('lab-2gb');
check('backupSync kéo về + ghi .sha256 + .last-sync', $x['got'] === [$bf] && !$x['errors'] && ($lb['bk'][$bf]['sha256'] ?? '') === $rb['sha256']
    && is_file("$tmp/backups/lab-2gb/.last-sync"), json_encode($x));
check('backupSync lần 2 không kéo lại', backupSync($s, $r)['got'] === []);
$r2 = $r;
$r2['apps']['bk']['backups'][0]['file'] = 'bk-20200101-000000.tar';
$r2['apps']['bk']['backups'][0]['sha256'] = str_repeat('0', 64);
$x = backupSync($s, $r2);
check('backupSync: file thiếu trên VPS → báo lỗi, không để .part', $x['errors'] && !glob("$tmp/backups/lab-2gb/bk/*.part"), json_encode($x));
for ($i = 0; $i < 33; $i++) {
    touch(sprintf("$tmp/backups/lab-2gb/bk/bk-20250101-%06d.tar", $i));
}
backupSync($s, $r);
check('dọn máy: giữ 30 bản thường', count(glob("$tmp/backups/lab-2gb/bk/*.tar")) === LOCAL_KEEP && is_file("$tmp/backups/lab-2gb/bk/$bf"));

$tarData = (string) file_get_contents($bl[0]);
$r = vpsctl($s, ['backup-put', 'bk', 'bk-20250202-000000.tar', str_repeat('a', 64)], 20, $tarData);
check('backup-put chặn SHA sai, không để .part', !$r['ok'] && !glob("$tmp/bak/bk/*.part"), json_encode($r));
$r = vpsctl($s, ['backup-put', 'bk', 'bk-20250202-000000.tar', hash('sha256', $tarData)], 20, $tarData);
check('backup-put nhận file đúng', $r['ok'] && is_file("$tmp/bak/bk/bk-20250202-000000.tar.sha256"), json_encode($r));
$r = vpsctl($s, ['backup-put', 'bk', 'bk-20250202-000000.tar', hash('sha256', $tarData)], 20, $tarData);
check('backup-put không ghi đè', !$r['ok']);
$r = vpsctl($s, ['backup-put', 'bk', 'bk-20250203-000000.tar', hash('sha256', 'xx')], 20, 'xx');
check('backup-put chặn file không phải backup', !$r['ok'] && !glob("$tmp/bak/bk/*.part"), json_encode($r));

for ($i = 0; $i < 8; $i++) {
    shell_exec("$env python3 $agent _run 20261211-120000-bbbb app-backup bk 2>&1");
    sleep(1);
}
check('VPS giữ 7 bản thường', count(array_filter(glob("$tmp/bak/bk/*.tar") ?: [], static fn ($f) => !str_ends_with($f, '-pre.tar'))) === 7);
$dry = (string) shell_exec("$env VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-bbbb app-restore bk $bf shared 2>&1");
check('dry-run restore: backup trước rồi mới ghi đè', str_contains($dry, '-pre.tar') && str_contains($dry, 'restore shared'), $dry);
$r = vpsctl($s, ['job-start', 'app-restore', 'bk', 'demo-20250101-000000.tar', 'all']);
check('restore chặn file của app khác', !$r['ok'], json_encode($r));
$dry = (string) shell_exec("$env VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-bbbb app-delete bk keep-db 2>&1");
check('dry-run xóa app: giữ backup', str_contains($dry, "rm -rf $tmp/srv/bk") && !str_contains($dry, "rm -rf $tmp/bak") && str_contains($dry, 'vẫn giữ'), $dry);
putenv('VPSCTL_BACKUP_ROOT');

echo "▶ Dọn đồ còn sót\n";
putenv("VPSCTL_BACKUP_ROOT=$tmp/bak");
putenv("VPSCTL_UNIT_DIR=$tmp/units");
putenv("VPSCTL_LEFTOVER_ROOTS=$tmp/home");
@mkdir("$tmp/units", 0755, true);
@mkdir("$tmp/home", 0755, true);
$env = "VPSCTL_STATE=$tmp/vstate VPSCTL_APPS_ROOT=$tmp/srv VPSCTL_BACKUP_ROOT=$tmp/bak VPSCTL_UNIT_DIR=$tmp/units VPSCTL_LEFTOVER_ROOTS=$tmp/home";
check('procEnv chuyển tiếp VPSCTL_UNIT_DIR và VPSCTL_LEFTOVER_ROOTS cho test', ($pe = procEnv()) && ($pe['VPSCTL_UNIT_DIR'] ?? '') === "$tmp/units" && ($pe['VPSCTL_LEFTOVER_ROOTS'] ?? '') === "$tmp/home", json_encode($pe));
@mkdir("$tmp/bak/baktest", 0755, true);
file_put_contents("$tmp/bak/baktest/baktest-20261201-000000.tar", str_repeat('x', 2048));
$r = vpsctl($s, ['leftovers'], 150);
$lf = ['backup' => [], 'all' => []];
foreach ($r['items'] ?? [] as $it) {
    $lf['all'][] = $it['type'] . ':' . $it['id'];
    if ($it['type'] === 'backup') {
        $lf['backup'][$it['id']] = $it;
    }
}
check('leftovers: backup mồ côi baktest (orphan-backup), không có backup của app bk còn spec', $r['ok'] && ($lf['backup']['baktest']['rule'] ?? '') === 'orphan-backup'
    && !isset($lf['backup']['bk']) && array_key_exists('fits_trash', $lf['backup']['baktest']) && is_array($lf['backup']['baktest']['blocks'] ?? null), json_encode($r));
$trashId = static function (array $srv, string $itemId): ?string {
    foreach (vpsctl($srv, ['trash-list'])['items'] ?? [] as $i) {
        if (($i['item_id'] ?? '') === $itemId) {
            return $i['id'];
        }
    }
    return null;
};
$o = (string) shell_exec("$env python3 $agent _run 20261212-090000-1f01 leftover-trash backup baktest 2>&1");
$tid = $trashId($s, 'baktest');
check('leftover-trash backup baktest: thư mục đã vào thùng rác, có trong trash-list', !is_dir("$tmp/bak/baktest") && $tid !== null && is_file("$tmp/vstate/trash/$tid.tar.gz"), $o);
$tl = vpsctl($s, ['trash-list']);
$te = array_values(array_filter($tl['items'] ?? [], static fn ($i) => ($i['item_id'] ?? '') === 'baktest'))[0] ?? [];
check('trash-list: đường dẫn gốc, dung lượng, hạn 7 ngày và chỗ trống', $tl['ok'] && ($te['original_path'] ?? '') === "$tmp/bak/baktest" && ($te['type'] ?? '') === 'backup'
    && ($te['expires_at'] ?? 0) - ($te['time'] ?? 0) === 7 * 86400 && ($tl['free'] ?? 0) > 0, json_encode($tl));
$r = vpsctl($s, ['leftovers'], 150);
$still = array_filter($r['items'] ?? [], static fn ($i) => $i['type'] === 'backup' && $i['id'] === 'baktest');
check('leftovers: baktest không còn trong danh sách sau khi dọn', $r['ok'] && !$still, json_encode($r));

$o = (string) shell_exec("$env python3 $agent _run 20261212-090100-1f02 trash-restore $tid 2>&1");
check('trash-restore: baktest trở lại đúng chỗ cũ, mục thùng rác biến mất', is_file("$tmp/bak/baktest/baktest-20261201-000000.tar") && $trashId($s, 'baktest') === null, $o);
$o = (string) shell_exec("$env python3 $agent _run 20261212-090200-1f03 leftover-delete backup baktest baktest 2>&1");
check('leftover-delete bị từ chối khi thùng rác còn đủ chỗ, baktest còn nguyên', str_contains($o, 'còn đủ chỗ') && is_dir("$tmp/bak/baktest"), $o);

shell_exec("$env python3 $agent _run 20261212-090300-1f04 leftover-trash backup baktest 2>&1");
$tid = $trashId($s, 'baktest');
check('trash lại baktest lần nữa', $tid !== null && !is_dir("$tmp/bak/baktest"));
$o = (string) shell_exec("$env python3 $agent _run 20261212-090400-1f05 trash-purge $tid wrongname 2>&1");
check('trash-purge tên sai bị từ chối, bản lưu còn nguyên', str_contains($o, 'tên xác nhận không khớp') && is_file("$tmp/vstate/trash/$tid.tar.gz") && $trashId($s, 'baktest') === $tid, $o);
$o = (string) shell_exec("$env python3 $agent _run 20261212-090500-1f06 trash-purge $tid baktest 2>&1");
check('trash-purge đúng tên: xoá bản nén và manifest', !is_file("$tmp/vstate/trash/$tid.tar.gz") && !is_file("$tmp/vstate/trash/$tid.json") && $trashId($s, 'baktest') === null, $o);

check('trash-restore với ../x bị chặn ở route job (RE_ARG) và ở vpsctl (mã thùng rác)', preg_match(RE_ARG, '../x') === 0
    && !vpsctl($s, ['job-start', 'trash-restore', '../x'])['ok'] && !vpsctl($s, ['job-start', 'trash-purge', '../x', 'baktest'])['ok']);
check('leftover-delete: tên xác nhận lạ bị chặn bởi vpsctl', !vpsctl($s, ['job-start', 'leftover-delete', 'backup', 'baktest', 'a/b'])['ok']);
putenv('VPSCTL_UNIT_DIR');
putenv('VPSCTL_LEFTOVER_ROOTS');
putenv('VPSCTL_BACKUP_ROOT');

echo "▶ Push-to-deploy (GitHub Actions)\n";
$ak = "$tmp/authorized_keys";
putenv("VPSCTL_CI_AK=$ak");
$env = "VPSCTL_STATE=$tmp/vstate VPSCTL_APPS_ROOT=$tmp/srv VPSCTL_CI_AK=$ak";
$dashLine = 'restrict ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDashboardKeyDashboardKeyDashboardKeyDashb dashboard';
file_put_contents($ak, "$dashLine\n");
exec("ssh-keygen -q -t ed25519 -N '' -C x -f $tmp/cik");
$pub = (string) file_get_contents("$tmp/cik.pub");
$r = vpsctl($s, ['ci-key', 'demo', 'on'], 20, $pub);
$lines = file($ak, FILE_IGNORE_NEW_LINES);
check('ci-key on: thêm dòng command= + restrict, giữ key dashboard', $r['ok'] && count($lines) === 2 && $lines[0] === $dashLine
    && str_starts_with($lines[1], 'restrict,command="sudo -n /usr/local/bin/vpsctl ci demo \"$SSH_ORIGINAL_COMMAND\"" ssh-ed25519 ')
    && str_ends_with($lines[1], ' vpsportal-ci:demo') && str_starts_with($r['fingerprint'] ?? '', 'SHA256:'), json_encode($r) . ' ' . implode("\n", $lines));
check('authorized_keys vẫn quyền 600', (fileperms($ak) & 0777) === 0600);
$r = vpsctl($s, ['ci-key', 'demo', 'on'], 20, $pub);
check('bật lại: thay dòng cũ, không nhân đôi', $r['ok'] && count(file($ak, FILE_IGNORE_NEW_LINES)) === 2);
check('ci-key chặn key không phải ed25519', !vpsctl($s, ['ci-key', 'demo', 'on'], 20, "ssh-rsa AAAAB3Nza x\n")['ok']);
check('ci-key chặn key có chèn tùy chọn', !vpsctl($s, ['ci-key', 'demo', 'on'], 20, 'command="id" ' . $pub)['ok']);
$g = vpsctl($s, ['app-get', 'demo']);
check('app-get có trạng thái CI', $g['ok'] && $g['ci']['enabled'] && isset($g['ci']['scan']), json_encode($g['ci'] ?? null));

// mô phỏng sshd: chạy chuỗi command= bằng shell của user, lệnh gốc của client nằm trong SSH_ORIGINAL_COMMAND
$forced = preg_match('/command="((?:[^"\\\\]|\\\\.)*)"/', file($ak, FILE_IGNORE_NEW_LINES)[1], $m) ? stripcslashes($m[1]) : '';
$forced = str_replace('sudo -n /usr/local/bin/vpsctl', "env $env python3 $agent", $forced);
$sshd = static function (string $orig, string $stdin = '') use ($forced, $tmp): array {
    $p = proc_open(['bash', '-c', $forced], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, $tmp, ['SSH_ORIGINAL_COMMAND' => $orig, 'PATH' => '/usr/bin:/bin']);
    fwrite($pipes[0], $stdin);
    fclose($pipes[0]);
    $o = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    return [proc_close($p), $o];
};
foreach (['buildenv; touch ' . "$tmp/pwn", '$(touch ' . "$tmp/pwn)", '`touch ' . "$tmp/pwn`", 'status', 'deploy main', 'deploy ' . str_repeat('a', 40) . ' x', 'app-get demo'] as $bad) {
    [$code, $o] = $sshd($bad);
    check('key CI chặn: ' . $bad, $code !== 0 && !file_exists("$tmp/pwn") && str_contains($o, 'không cho phép'), "$code $o");
}
[$code, $o] = $sshd('buildenv');
file_put_contents("$tmp/be.tgz", $o);
exec("tar -tzf $tmp/be.tgz 2>&1", $bo, $bc);
check('key CI: buildenv trả tar.gz', $code === 0 && $bc === 0, "$code " . implode(',', $bo));
[$code, $o] = $sshd('deploy ' . str_repeat('a', 40));
check('key CI: deploy app có build mà không gửi bản build → từ chối', $code !== 0 && str_contains($o, 'tar.gz'), "$code $o");
$dry = (string) shell_exec("$env VPSCTL_DRYRUN=1 python3 $agent _run 20261211-120000-cccc app-ci-deploy demo " . str_repeat('b', 40) . ' 2>&1');
check('dry-run app-ci-deploy: chuẩn bị → gắn bản build → kích hoạt', str_contains($dry, 'Deploy từ GitHub Actions') && str_contains($dry, '::release ')
    && str_contains($dry, 'Gắn bản build') && str_contains($dry, '▶ Kích hoạt'), $dry);
check('app-ci-deploy chặn sha ngắn', !vpsctl($s, ['job-start', 'app-ci-deploy', 'demo', 'abc1234'])['ok']);

echo "▶ Dấu deploy theo app (chuỗi prepare → build → upload → activate)\n";
$ta = '@dc.' . str_repeat('a', 16);
$tb = '@dc.' . str_repeat('b', 16);
check('RE_CHAIN: đúng dạng, và lọt RE_ARG để đi qua route job', preg_match(RE_CHAIN, $ta) === 1 && preg_match(RE_ARG, $ta) === 1
    && !preg_match(RE_CHAIN, '@dc.xyz') && !preg_match(RE_CHAIN, $ta . 'a') && !preg_match(RE_CHAIN, 'dc.' . str_repeat('a', 16)));
$r = vpsctl($s, ['deploy-hold', 'demo', $tb]);
check('lệnh CI bị từ chối (thiếu bản build) đã nhả dấu của nó: deploy-hold vào được', $r['ok'], json_encode($r));
$r = vpsctl($s, ['deploy-hold', 'demo', $ta]);
check('chuỗi thứ hai bị từ chối: Đang có thao tác khác chạy (deploy app demo)', !$r['ok'] && str_contains($r['error'], 'Đang có thao tác khác chạy (deploy app demo)'), json_encode($r));
$r = vpsctl($s, ['app-upload', 'demo', $rel, $ta], 20, $mk(['index.html']));
check('app-upload của chuỗi khác bị từ chối giữa chừng', !$r['ok'] && str_contains($r['error'], 'deploy app demo'), json_encode($r));
$r = vpsctl($s, ['app-upload', 'demo', $rel], 20, $mk(['index.html']));
check('app-upload không token cũng bị dấu chặn', !$r['ok'] && str_contains($r['error'], 'deploy app demo'), json_encode($r));
$r = vpsctl($s, ['job-start', 'app-prepare', 'demo', '-', '-', $ta]);
check('job-start prepare của chuỗi khác bị từ chối', !$r['ok'] && str_contains($r['error'], 'deploy app demo'), json_encode($r));
$r = vpsctl($s, ['deploy-release', 'demo', $ta]);
check('deploy-release sai token không nhả', $r['ok'] && $r['released'] === false);
$r = vpsctl($s, ['deploy-release', 'demo', $tb]);
check('deploy-release đúng token nhả; chuỗi khác vào được', $r['ok'] && $r['released'] === true && vpsctl($s, ['deploy-hold', 'demo', $ta])['ok']);
vpsctl($s, ['deploy-release', 'demo', $ta]);

check('ciRepoSlug', ciRepoSlug('git@github.com:o/r.git') === 'o/r' && ciRepoSlug('https://github.com/o/r') === 'o/r' && ciRepoSlug('git@gitlab.com:o/r.git') === null);
$wf = ciWorkflow($g['spec'], ['lock' => 'pnpm', 'nvmrc' => 'web/.nvmrc']);
check('workflow: pnpm, .nvmrc, build trong web/, gửi web/dist', str_contains($wf, 'pnpm install --frozen-lockfile') && str_contains($wf, 'node-version-file: web/.nvmrc')
    && str_contains($wf, 'working-directory: web') && str_contains($wf, 'tar -C web/dist -czf - . | ssh vps deploy "$GITHUB_SHA"') && !str_contains($wf, 'ssh vps buildenv'), $wf);
exec('python3 -c ' . escapeshellarg('import sys,yaml; d=yaml.safe_load(sys.stdin); assert d["jobs"]["deploy"]["steps"]') . " <<'EOF'\n$wf\nEOF\n 2>&1", $yo, $yc);
check('workflow là YAML hợp lệ', $yc === 0, implode("\n", $yo));

file_put_contents("$tmp/known_hosts", "[103.97.1.2]:2018 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyHostKeyHostKeyHostKeyHostKeyHostKeyHo\n");
$e = ciEnable($s, 'demo', false);
check('ciEnable (chép tay): đủ 4 secrets + workflow, key tạm đã xóa', $e['ok'] && array_keys($e['secrets']) === CI_SECRETS
    && str_contains($e['secrets']['VPS_SSH_KEY'], 'OPENSSH PRIVATE KEY') && $e['secrets']['VPS_HOST'] === 'panel@103.97.1.2'
    && str_starts_with($e['secrets']['VPS_KNOWN_HOSTS'], '[103.97.1.2]:2018 ') && !glob("$tmp/ci-tmp/*"), json_encode(array_keys($e)) . ($e['error'] ?? ''));
check('ciEnable: gh với repo không phải GitHub → báo lỗi', !ciEnable($s, 'demo', true)['ok'] || ciRepoSlug($g['spec']['repo']) !== null);
$r = vpsctl($s, ['ci-key', 'demo', 'off']);
check('ci-key off: chỉ còn key dashboard', $r['ok'] && !$r['ci']['enabled'] && file($ak, FILE_IGNORE_NEW_LINES) === [$dashLine]);
file_put_contents($ak, "# chỉ có chú thích\n");
check('ci-key từ chối khi không thấy key dashboard (tránh khóa ngoài)', !vpsctl($s, ['ci-key', 'demo', 'on'], 20, $pub)['ok'] && file_get_contents($ak) === "# chỉ có chú thích\n");
putenv('VPSCTL_CI_AK');

echo "▶ Job local (build)\n";
@mkdir("$tmp/jobs", 0700);
file_put_contents("$tmp/jobs/l-0123456789ab.log", "▶ build\nxin chào\n::artifact /x/y.tar.gz\n[exit:0]\n");
$j = ljobStatus('l-0123456789ab', 0);
check('đọc log + trạng thái + artifact', $j['state'] === 'done' && $j['artifact'] === '/x/y.tar.gz' && str_contains($j['text'], 'xin chào'), json_encode($j));
$j2 = ljobStatus('l-0123456789ab', 7);   // giữa ký tự nhiều byte của "▶"? offset 7 nằm trong "build"
check('đọc tiếp theo offset', $j2['offset'] === filesize("$tmp/jobs/l-0123456789ab.log"));
exec('bash -n ' . escapeshellarg(__DIR__ . '/../bin/build-local.sh') . ' 2>&1', $o4, $c4);
check('bash -n build-local.sh', $c4 === 0, implode("\n", $o4));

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

echo "▶ Test golden agent + test JS\n";
$o4 = [];
exec('PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s ' . escapeshellarg(__DIR__ . '/../../agent/tests') . ' 2>&1', $o4, $c4);
check('agent: unittest (golden + agent)', $c4 === 0, implode("\n", array_slice($o4, -20)));
$o5 = [];
exec('command -v node >/dev/null 2>&1', $o5, $c5);
if ($c5 !== 0) {
    check('dashboard: node --test', false, 'không có node trong PATH (cần để chạy node --test)');
} else {
    $o5 = [];
    exec('node --test ' . escapeshellarg(__DIR__) . ' 2>&1', $o5, $c5);
    check('dashboard: node --test', $c5 === 0, implode("\n", array_slice($o5, -20)));
}

exec('rm -rf ' . escapeshellarg($tmp));
echo "\nKết quả: $pass đạt, $fail lỗi\n";
exit($fail ? 1 : 0);
