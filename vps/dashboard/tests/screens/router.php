<?php
declare(strict_types=1);

/* =====================================================================
 *  Router cho `php -S` dùng khi chụp ảnh màn hình (tests/screens/shoot.sh).
 *    - ?part=...  trả JSON từ fixtures.json (dữ liệu bịa), không bao giờ gọi SSH.
 *    - ?act=...   trả {"ok":true,"out":""}, không làm gì cả.
 *    - còn lại    trả file tĩnh của dashboard hoặc trang thật index.php (có thể ép theme bằng ?shot_theme=light|dark).
 *  Router không nạp thư viện SSH của dashboard và không ghi gì ngoài thư mục VPSPORTAL_DATA.
 * ===================================================================== */

if (PHP_SAPI !== 'cli-server' || !in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
    http_response_code(403);
    exit('Forbidden');
}

$home = (string) (getenv('HOME') ?: '');
$data = (string) getenv('VPSPORTAL_DATA');
if ($data === '' || ($home !== '' && rtrim($data, '/') === $home . '/.vpsportal')) {
    http_response_code(500);
    exit('Router chụp màn hình cần VPSPORTAL_DATA trỏ vào một thư mục tạm, khác ~/.vpsportal (không dùng dữ liệu thật).');
}

$path = (string) parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH);
$docroot = (string) ($_SERVER['DOCUMENT_ROOT'] ?? '');
$method = (string) ($_SERVER['REQUEST_METHOD'] ?? 'GET');

/** Giá trị tương đối theo giờ hiện tại, để dữ liệu mẫu luôn "mới": "@now-3600" (giây), "…@date-3600…" (YYYYmmdd-HHMMSS, dùng trong tên file / mã release),
 *  {"$ts":[n,bước]}, {"$wave":[nền,biên độ,n,chu kỳ,pha]}. */
function expand(mixed $v, int $now): mixed
{
    if (is_string($v)) {
        if (preg_match('/^@now([+-]\d+)?$/', $v, $m)) {
            return $now + (int) ($m[1] ?? 0);
        }
        return str_contains($v, '@date')
            ? preg_replace_callback('/@date([+-]\d+)/', static fn (array $m): string => date('Ymd-His', $now + (int) $m[1]), $v)
            : $v;
    }
    if (!is_array($v)) {
        return $v;
    }
    if (count($v) === 1 && isset($v['$ts'])) {
        [$n, $step] = $v['$ts'];
        $end = intdiv($now, $step) * $step;
        return array_map(static fn (int $i): int => $end - ($n - 1 - $i) * $step, range(0, $n - 1));
    }
    if (count($v) === 1 && isset($v['$wave'])) {
        [$base, $amp, $n, $period, $phase] = $v['$wave'];
        return array_map(static fn (int $i): float => round($base + $amp * sin(2 * M_PI * ($i + $phase) / $period), 2), range(0, $n - 1));
    }
    $out = [];
    foreach ($v as $k => $x) {
        $out[is_string($k) ? expand($k, $now) : $k] = expand($x, $now);
    }
    return $out;
}

/** Phản hồi JSON. */
function reply(array $d, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($d, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/* thư mục mã nguồn và test không được phục vụ như file tĩnh */
if (preg_match('#^/(tests|lib|bin)(/|$)#', $path)) {
    http_response_code(404);
    exit('Not found');
}

/* file tĩnh (assets, font, uPlot): để máy chủ built-in phục vụ */
if ($method === 'GET' && $path !== '/' && !str_ends_with($path, '.php') && is_file($docroot . $path)) {
    return false;
}

if ($method === 'GET' && isset($_GET['part'])) {
    $part = (string) $_GET['part'];
    if (!preg_match('/^[a-z0-9-]+$/', $part)) {
        reply(['ok' => false, 'error' => 'bad request'], 400);
    }
    $fx = json_decode((string) file_get_contents(__DIR__ . '/fixtures.json'), true);
    $byServer = is_array($fx) && is_array($fx[$part] ?? null) ? $fx[$part] : null;
    if ($byServer === null) {
        reply(['ok' => false, 'error' => 'chưa có fixture cho ' . $part]);
    }
    $id = (string) ($_GET['id'] ?? '*');
    $sub = (string) ($_GET['job'] ?? $_GET['app'] ?? '');
    $hit = $byServer[$id . '/' . $sub] ?? $byServer[$id] ?? $byServer['*'] ?? ['ok' => false, 'error' => 'chưa có fixture cho ' . $part];
    $hit = expand($hit, time());
    if ($part === 'job' && (int) ($_GET['off'] ?? 0) > 0 && is_array($hit)) {   // đã đọc hết log mẫu: lần hỏi sau không có chữ mới
        $hit['text'] = '';
        $hit['offset'] = (int) $_GET['off'];
    }
    reply(is_array($hit) ? $hit : ['ok' => false, 'error' => 'fixture sai dạng']);
}

if (isset($_GET['act'])) {
    reply(['ok' => true, 'out' => '']);
}

/* trang thật; ép theme nếu ?shot_theme=light|dark (script chạy trước script áp màu có sẵn của trang) */
$theme = (string) ($_GET['shot_theme'] ?? '');
ob_start(static function (string $html) use ($theme): string {
    if ($theme === 'light' || $theme === 'dark') {
        $inject = "<script>localStorage.setItem('dp.theme','" . $theme . "')</script>";
        $pos = strpos($html, '<head>');
        if ($pos !== false) {
            $html = substr_replace($html, $inject, $pos + 6, 0);
        }
    }
    return $html;
});
require $docroot . '/index.php';
