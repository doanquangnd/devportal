<?php
declare(strict_types=1);

/* Unit test nhỏ cho phần đọc log tăng dần và đếm (không cần nginx/MySQL).
 * Chạy: php tests/unit.php */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
define('DEVPORTAL', 1);
require __DIR__ . '/../lib/bootstrap.php';
require __DIR__ . '/../lib/probes.php';
require __DIR__ . '/../lib/store.php';
require __DIR__ . '/../lib/sitemon.php';

$pass = 0;
$fail = 0;
function check(string $name, bool $ok, string $detail = ''): void
{
    global $pass, $fail;
    $ok ? $pass++ : $fail++;
    echo ($ok ? '  ✔ ' : '  ✘ ') . $name . ($ok || $detail === '' ? '' : " → $detail") . "\n";
}

$dir = sys_get_temp_dir() . '/dp-unit-' . bin2hex(random_bytes(4));
mkdir($dir);
$log = "$dir/devportal.log";

echo "▶ tailNew\n";
file_put_contents($log, "1.0 a.test 200 0.010\n");
[$st, $txt] = tailNew($log, null);
check('lần đầu chỉ đánh dấu cuối file', $txt === '' && $st['pos'] === filesize($log));

file_put_contents($log, "2.0 a.test 500 0.020\n3.0 b.test 200 0.1", FILE_APPEND);
[$st, $txt] = tailNew($log, $st);
check('đọc dòng mới, bỏ dòng dở dang', $txt === "2.0 a.test 500 0.020\n", json_encode($txt));

file_put_contents($log, "00\n", FILE_APPEND);
[$st, $txt] = tailNew($log, $st);
check('dòng dở dang được đọc ở lượt sau', $txt === "3.0 b.test 200 0.100\n", json_encode($txt));

// logrotate: file cũ đổi tên thành .1 (còn dòng chưa đọc), file mới được tạo
file_put_contents($log, "4.0 a.test 200 0.030\n", FILE_APPEND);
rename($log, "$log.1");
file_put_contents($log, "5.0 c.test 502 1.000\n");
[$st, $txt] = tailNew($log, $st);
check('logrotate: đọc nốt file .1 rồi file mới', $txt === "4.0 a.test 200 0.030\n5.0 c.test 502 1.000\n", json_encode($txt));

[$st2, $txt] = tailNew($log, $st);
check('không có gì mới thì trả rỗng', $txt === '' && $st2 === $st);

echo "▶ nginxCount\n";
$c = nginxCount("1.0 shofy.test 200 0.100\n2.0 shofy.test 503 0.300\n3.0 pma.test 200 0.050\n3.1 localhost 404 0.001\nrác\n");
check('đếm theo site (bỏ .test)', ($c['shofy']['req'] ?? 0) === 2 && ($c['shofy']['s5xx'] ?? 0) === 1, json_encode($c));
check('thời gian xử lý cộng dồn', abs(($c['shofy']['rt_sum'] ?? 0) - 0.4) < 1e-9);
check('host khác giữ nguyên tên an toàn', isset($c['pma'], $c['localhost']));
check('bỏ dòng rác', array_sum(array_column($c, 'req')) === 4);

echo "▶ laravelNewErrors\n";
mkdir("$dir/site/storage/logs", 0777, true);
$lf = "$dir/site/storage/logs/laravel.log";
file_put_contents($lf, "[2026-12-06 10:00:00] local.ERROR: cũ\n");
[$ls, $n] = laravelNewErrors("$dir/site", []);
check('lần đầu không đếm lỗi cũ', $n === 0);
file_put_contents($lf, "[2026-12-06 10:01:00] local.ERROR: mới\n#0 stack\n[2026-12-06 10:01:01] local.INFO: ok\n[2026-12-06 10:01:02] production.CRITICAL: x\n", FILE_APPEND);
[$ls, $n] = laravelNewErrors("$dir/site", $ls);
check('đếm ERROR + CRITICAL mới, bỏ INFO và stack', $n === 2, "n=$n");

echo "▶ metricSafe\n";
check('ký tự lạ thành _', metricSafe('My.Site') === 'my_site');

array_map('unlink', array_merge(glob("$dir/site/storage/logs/*") ?: [], glob("$dir/*.log*") ?: []));
@rmdir("$dir/site/storage/logs");
@rmdir("$dir/site/storage");
@rmdir("$dir/site");
@rmdir($dir);

echo "\nKết quả: $pass đạt, $fail lỗi\n";
exit($fail === 0 ? 0 : 1);
