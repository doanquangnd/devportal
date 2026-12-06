<?php
declare(strict_types=1);

/* Dev Portal: quét dung lượng dự án (chạy nền từ portal, hoặc tay).
 *   php du.php            quét mọi dự án + cache dùng chung
 *   php du.php <đường dẫn> chỉ quét lại một dự án
 * Kết quả: ~/.devportal/du.json */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('DEVPORTAL', 1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/probes.php';
require __DIR__ . '/lib/sitemon.php';
require __DIR__ . '/lib/nginx.php';
require __DIR__ . '/lib/projects.php';
require __DIR__ . '/lib/procs.php';
require __DIR__ . '/lib/diskusage.php';

@mkdir(dirname(duPath()), 0700, true);
$lock = fopen(dirname(duPath()) . '/du.lock', 'c');
// lượt quét khác đang chạy: đợi (tối đa vài phút) thay vì bỏ, để quét lại sau khi dọn luôn được chạy
if ($lock === false || !flock($lock, LOCK_EX)) {
    fwrite(STDERR, "du: không lấy được khóa\n");
    exit(1);
}
$only = $argv[1] ?? null;
$t = microtime(true);
$d = duScan($only !== null && $only !== '' ? $only : null);
$sum = array_sum(array_column($d['projects'], 'kb'));
printf("xong: %d dự án, %.1f GB, %.1fs\n", count($d['projects']), $sum / 1048576, microtime(true) - $t);
