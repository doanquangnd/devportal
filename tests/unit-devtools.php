<?php
declare(strict_types=1);

/* Unit test cho file hosts, tác vụ dự án, phân loại cổng và dọn dung lượng.
 * Chạy trên thư mục tạm (HOME giả + projects_dir giả), không đụng dự án thật.
 * Chạy: php tests/unit-devtools.php */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
define('DEVPORTAL', 1);
require __DIR__ . '/../lib/bootstrap.php';
require __DIR__ . '/../lib/probes.php';
require __DIR__ . '/../lib/sitemon.php';
require __DIR__ . '/../lib/nginx.php';
require __DIR__ . '/../lib/projects.php';
require __DIR__ . '/../lib/hosts.php';
require __DIR__ . '/../lib/procs.php';
require __DIR__ . '/../lib/diskusage.php';

$pass = 0;
$fail = 0;
function check(string $name, bool $ok, string $detail = ''): void
{
    global $pass, $fail;
    $ok ? $pass++ : $fail++;
    echo ($ok ? '  ✔ ' : '  ✘ ') . $name . ($ok || $detail === '' ? '' : " → $detail") . "\n";
}

$tmp = sys_get_temp_dir() . '/dp-unit2-' . bin2hex(random_bytes(4));
$base = "$tmp/projects";
mkdir("$tmp/.devportal", 0700, true);
$HOME = $tmp; // trước lần gọi cfg() đầu tiên: settings() đọc $HOME/.devportal/settings.json
file_put_contents("$tmp/.devportal/settings.json", json_encode(['projects_dir' => $base]));

/* ---------- hosts ---------- */
echo "▶ hosts\n";
$h = hostsParse("# comment\r\n127.0.0.1 localhost\r\n127.0.0.1  a.test b.test # chú thích\r\n  ::1 c.test\r\n#127.0.0.1 off.test\r\n10.0.0.1 A.Test\r\n");
check('đọc nhiều tên trên một dòng', ($h['a.test'] ?? '') === '127.0.0.1' && ($h['b.test'] ?? '') === '127.0.0.1');
check('bỏ dòng chú thích', !isset($h['off.test']));
check('IPv6 và chữ hoa', ($h['c.test'] ?? '') === '::1' && isset($h['a.test']));
check('tên đầu tiên thắng', $h['a.test'] === '127.0.0.1');
$ps = hostsPsScript(['x.test', 'y-z.test']);
check('lệnh PowerShell có đủ domain', str_contains($ps, '127.0.0.1 x.test') && str_contains($ps, '127.0.0.1 y-z.test') && str_contains($ps, 'flushdns'));
check('regex domain chặn ký tự lạ', !preg_match(RE_HOST, 'a.test"; rm') && !preg_match(RE_HOST, 'a$(x).test') && preg_match(RE_HOST, 'my-app.test') === 1);
$r = hostsElevate(['bad"name.test']);
check('hostsElevate từ chối domain lạ', !$r['ok']);

/* ---------- dự án giả ---------- */
$app = "$base/web/app";
mkdir("$app/node_modules/pkg/node_modules/deep", 0777, true);
mkdir("$app/.next/cache", 0777, true);
mkdir("$app/src", 0777, true);
mkdir("$tmp/outside", 0777, true);
file_put_contents("$app/package.json", json_encode(['scripts' => ['dev' => 'vite', 'build' => 'vite build', 'lint' => 'eslint .']]));
file_put_contents("$app/node_modules/pkg/index.js", str_repeat('x', 200000));
file_put_contents("$app/.next/cache/a", str_repeat('y', 100000));
file_put_contents("$tmp/outside/keep.txt", 'giữ lại');
symlink("$tmp/outside", "$app/build");      // symlink ra ngoài: không được dọn
$lar = "$base/web/api";
mkdir("$lar/storage/logs", 0777, true);
mkdir("$lar/vendor/x", 0777, true);
file_put_contents("$lar/artisan", '<?php');
file_put_contents("$lar/composer.json", '{}');
file_put_contents("$lar/storage/logs/laravel.log", str_repeat('l', 70000));
file_put_contents("$lar/storage/logs/.gitignore", "*\n");
file_put_contents("$lar/vendor/x/a.php", str_repeat('v', 80000));

echo "▶ dự án & tác vụ\n";
$items = projects()['items'];
check('tìm thấy 2 dự án trong thư mục giả', count($items) === 2, json_encode(array_column($items, 'name')));
$t = dirTasks($app);
check('tác vụ npm: dev + build, bỏ lint', isset($t['npm-dev'], $t['npm-build']) && !isset($t['npm-lint']), implode(',', array_keys($t)));
check('đã có node_modules: không gợi ý npm install', !isset($t['npm-install']));
check('build là tác vụ chạy 1 lần', $t['npm-build'][3] === 'once');
$t = dirTasks($lar);
check('tác vụ Laravel', isset($t['serve'], $t['queue'], $t['schedule']) && !isset($t['horizon']));
check('lệnh là mảng argv cố định', $t['queue'][2] === ['php', 'artisan', 'queue:work', '--tries=3']);
$p = projectByPath($app);
check('projectByPath chỉ nhận dự án đã biết', $p !== null && projectByPath('/etc') === null && projectByPath("$app/..") === null);
$u = taskUnit($p, 'npm-dev');
check('tên unit hợp lệ', (bool) preg_match(RE_UNIT, $u), $u);
check('tên unit không chứa ký tự lạ', taskUnit(['group' => 'A B', 'name' => 'x;rm -rf'], 'Ý dev') === 'dp-a-b-x-rm-rf--dev.service');
$r = procStart($app, 'npm-lint');
check('procStart từ chối tác vụ không có trong danh sách', !$r['ok']);
$r = procStart('/etc', 'npm-dev');
check('procStart từ chối dự án lạ', !$r['ok']);
check('procStop/procLog từ chối unit lạ', !procStop('nginx.service')['ok'] && !procLog('../x.service')['ok']);

echo "▶ phân loại cổng\n";
check('tác vụ portal', procCategory('/user.slice/user-1000.slice/user@1000.service/app.slice/dp-web-app--npm-dev.service', 'node', '') === 'task');
check('dịch vụ hệ thống', procCategory('/system.slice/nginx.service', 'nginx', '') === 'service');
check('user service', procCategory('/user.slice/user-1000.slice/user@1000.service/app.slice/foo.service', 'foo', '') === 'service');
check('editor', procCategory('/user.slice/user-1000.slice/session-3.scope', 'node', '/home/u/.vscode-server/bin/x/node') === 'editor');
check('khác', procCategory('/user.slice/user-1000.slice/session-3.scope', 'node', 'node server.js') === 'other');

echo "▶ dung lượng\n";
$d = duProject($p);
$rels = array_column($d['items'], 'rel');
check('thấy node_modules và .next', in_array('node_modules', $rels, true) && in_array('.next', $rels, true), implode(',', $rels));
check('không lấy node_modules lồng bên trong', !in_array('node_modules/pkg/node_modules', $rels, true));
check('bỏ qua symlink build', !in_array('build', $rels, true));
$dl = duProject(projectByPath($lar));
$byRel = array_column($dl['items'], null, 'rel');
check('Laravel: vendor + storage/logs', isset($byRel['vendor'], $byRel['storage/logs']) && $byRel['storage/logs']['clean'] === 'logs');

[$cmd] = duCleanCmd($app, 'build');
check('từ chối thư mục là symlink', $cmd === null);
foreach (['../app/node_modules', 'node_modules/', './node_modules', 'src', '/node_modules', 'node_modules/../src'] as $bad) {
    [$cmd] = duCleanCmd($app, $bad);
    check("từ chối '$bad'", $cmd === null);
}
[$cmd] = duCleanCmd('/etc', 'nginx');
check('từ chối dự án lạ', $cmd === null);

[$cmd] = duCleanCmd($app, 'node_modules');
check('node_modules: lệnh rm đúng đường dẫn', $cmd === 'rm -rf -- ' . escapeshellarg("$app/node_modules"), (string) $cmd);
exec($cmd);
check('đã xóa node_modules, giữ mã nguồn', !is_dir("$app/node_modules") && is_dir("$app/src") && is_file("$app/package.json"));
check('dirTasks gợi ý npm install khi thiếu node_modules', isset(dirTasks($app)['npm-install']));
[$cmd] = duCleanCmd($lar, 'storage/logs');
exec((string) $cmd);
check('dọn log: chỉ xóa *.log', !is_file("$lar/storage/logs/laravel.log") && is_file("$lar/storage/logs/.gitignore"));
check('thư mục ngoài symlink còn nguyên', is_file("$tmp/outside/keep.txt"));

exec('rm -rf -- ' . escapeshellarg($tmp));
echo "\nKết quả: $pass đạt, $fail lỗi\n";
exit($fail === 0 ? 0 : 1);
