<?php
declare(strict_types=1);

/* Dev Portal: so file hosts của Windows với các domain .test đang dùng trong nginx.
 * Đọc thẳng /mnt/c/... (không cần quyền). Thêm domain cần quyền Administrator bên Windows:
 * portal sinh sẵn lệnh PowerShell để dán, hoặc bật hộp thoại UAC qua powershell.exe. */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const HOSTS_FILE = '/mnt/c/Windows/System32/drivers/etc/hosts';
const HOSTS_IP   = '127.0.0.1';
const RE_HOST    = '/^(?=.{1,190}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/';
const PS_EXE     = POWERSHELL;

/** Tên miền trong file hosts: domain => ip (bỏ dòng chú thích). */
function hostsParse(string $text): array
{
    $r = [];
    foreach (preg_split('/\r?\n/', $text) ?: [] as $l) {
        $l = trim((string) preg_replace('/#.*/', '', $l));
        $p = preg_split('/\s+/', $l) ?: [];
        if (count($p) < 2) {
            continue;
        }
        foreach (array_slice($p, 1) as $h) {
            $r[strtolower($h)] ??= $p[0];
        }
    }
    return $r;
}

/** Mọi domain cụ thể cần có trong hosts: tên server nginx + domain wildcard của từng dự án. */
function hostsWanted(): array
{
    $want = [];
    foreach (nginxServers() as $s) {
        foreach ($s['names'] as $n) {
            $n = strtolower($n);
            if ($n !== '_' && $n !== 'localhost' && !str_starts_with($n, '~') && !str_contains($n, '*') && preg_match(RE_HOST, $n)) {
                $want[$n] = $s['file'];
            }
        }
    }
    foreach (projects()['items'] as $p) {
        foreach ($p['domains'] as $d => $file) {
            $d = strtolower($d);
            if (preg_match(RE_HOST, $d)) {
                $want[$d] ??= $file;
            }
        }
    }
    ksort($want);
    return $want;
}

/** Lệnh PowerShell (chạy với quyền Administrator) để thêm các domain còn thiếu. */
function hostsPsScript(array $domains): string
{
    $lines = implode('`r`n', array_map(static fn ($d) => HOSTS_IP . ' ' . $d, $domains));
    return '$f="$env:windir\System32\drivers\etc\hosts"; '
        . 'Add-Content -Path $f -Encoding ASCII -Value "`r`n# Dev Portal ' . date('Y-m-d') . '`r`n' . $lines . '"; '
        . 'ipconfig /flushdns | Out-Null';
}

function hostsCheck(): array
{
    $readable = is_readable(HOSTS_FILE);
    $have = $readable ? hostsParse((string) file_get_contents(HOSTS_FILE)) : [];
    $items = [];
    $missing = [];
    foreach (hostsWanted() as $d => $file) {
        $ip = $have[$d] ?? null;
        $items[] = ['domain' => $d, 'file' => $file, 'ip' => $ip,
                    'ok' => $ip !== null && in_array($ip, ['127.0.0.1', '::1'], true)];
        if ($ip === null) {
            $missing[] = $d;
        }
    }
    return [
        'ok'       => $readable,
        'path'     => 'C:\Windows\System32\drivers\etc\hosts',
        'error'    => $readable ? null : 'Không đọc được ' . HOSTS_FILE . ' (WSL chưa gắn ổ C?)',
        'items'    => $items,
        'missing'  => $missing,
        'ps'       => $missing ? hostsPsScript($missing) : null,
        'canElevate' => is_file(PS_EXE),
    ];
}

/** Mở PowerShell quyền Administrator (Windows hiện hộp thoại UAC) để thêm domain. */
function hostsElevate(array $domains): array
{
    $domains = array_values(array_unique(array_map('strtolower', $domains)));
    if (!$domains || count($domains) > 100) {
        return ['ok' => false, 'out' => 'không có domain'];
    }
    foreach ($domains as $d) {
        if (!preg_match(RE_HOST, $d)) {
            return ['ok' => false, 'out' => "domain không hợp lệ: $d"];
        }
    }
    // chỉ nhận domain portal đang báo thiếu (không cho ghi domain tùy ý vào hosts)
    $missing = hostsCheck()['missing'];
    $extra = array_diff($domains, $missing);
    if ($extra) {
        return ['ok' => false, 'out' => 'domain không nằm trong danh sách thiếu: ' . implode(', ', array_slice($extra, 0, 5))];
    }
    if (!is_file(PS_EXE)) {
        return ['ok' => false, 'out' => 'không tìm thấy powershell.exe (interop của WSL tắt?)'];
    }
    // -EncodedCommand nhận UTF-16LE base64: không có ký tự đặc biệt nào đi qua shell
    $inner = base64_encode(mb_convert_encoding(hostsPsScript($domains), 'UTF-16LE', 'UTF-8'));
    $outer = "Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile','-EncodedCommand','$inner'";
    // Start-Process -Verb RunAs: Windows hiện hộp thoại UAC; bấm "Không" thì Start-Process báo lỗi
    [$code, $msg] = powershell($outer, 60);
    if ($code !== 0) {
        return ['ok' => false, 'out' => $msg ?: 'đã hủy hộp thoại UAC hoặc lỗi powershell'];
    }
    return ['ok' => true, 'out' => 'Đã gửi yêu cầu. Bấm "Có" trong hộp thoại UAC của Windows rồi tải lại.'];
}
