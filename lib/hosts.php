<?php
declare(strict_types=1);

/* Dev Portal: so file hosts của Windows với các domain đang dùng trong nginx.
 * Domain *.localhost không cần hosts (trình duyệt tự trỏ về 127.0.0.1) nên bị bỏ qua.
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

/** Trình duyệt tự phân giải localhost và *.localhost (RFC 6761): không cần file hosts. */
function hostsAuto(string $d): bool
{
    return $d === 'localhost' || str_ends_with($d, '.localhost');
}

/** Domain cần có trong file hosts: bỏ *.localhost (trình duyệt tự phân giải). */
function hostsWanted(): array
{
    return array_filter(siteDomains(), static fn ($d) => !hostsAuto((string) $d), ARRAY_FILTER_USE_KEY);
}

/** Mọi domain cụ thể đang dùng: tên server nginx + domain wildcard của từng dự án (domain => file nguồn). */
function siteDomains(): array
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

/** File .cmd (chạy quyền Administrator) thêm domain vào hosts, tự kiểm tra lại sau khi ghi. */
function hostsCmdScript(array $domains): string
{
    $l = ['@echo off', 'chcp 65001 >nul', 'set "H=%SystemRoot%\System32\drivers\etc\hosts"', 'echo Dev Portal: them ' . count($domains) . ' domain vao %H%',
          '>>"%H%" echo(', '>>"%H%" echo # Dev Portal ' . date('Y-m-d')];
    foreach ($domains as $d) {
        $l[] = '>>"%H%" echo ' . HOSTS_IP . ' ' . $d;
    }
    $l[] = 'set FAIL=0';
    foreach ($domains as $d) {
        $l[] = 'findstr /x /l /c:"' . HOSTS_IP . ' ' . $d . '" "%H%" >nul || set FAIL=1';
    }
    $l[] = 'ipconfig /flushdns >nul';
    $l[] = 'if %FAIL%==1 (echo. & echo LOI: khong ghi duoc file hosts. Antivirus ^(Kaspersky...^) co the dang bao ve file nay. & echo Cho phep trong antivirus roi thu lai. & pause & exit /b 1)';
    $l[] = 'echo Xong. & timeout /t 3 >nul';
    return implode("\r\n", $l) . "\r\n";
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
    // Không dùng -EncodedCommand/-WindowStyle Hidden: antivirus (Kaspersky…) chặn mẫu lệnh đó.
    // Ghi một file .cmd dễ đọc vào %TEMP% của Windows rồi chỉ xin quyền chạy nó.
    [$code, $temp] = powershell('Write-Output $env:TEMP', 20);
    $temp = trim((string) strrchr("\n" . $temp, "\n"));
    $dir = $code === 0 && preg_match('/^[A-Za-z]:\\\\/', $temp) ? trim((string) shell_exec('wslpath -u ' . escapeshellarg($temp) . ' 2>/dev/null')) : '';
    if ($dir === '' || !is_dir($dir) || !is_writable($dir)) {
        return ['ok' => false, 'out' => 'Không tìm được thư mục TEMP của Windows: ' . ($temp ?: 'powershell lỗi')];
    }
    $file = $dir . '/devportal-hosts.cmd';
    if (file_put_contents($file, hostsCmdScript($domains)) === false) {
        return ['ok' => false, 'out' => "Không ghi được $file"];
    }
    $win = rtrim($temp, '\\') . '\devportal-hosts.cmd';
    // Start-Process -Verb RunAs: Windows hiện hộp thoại UAC; bấm "Không" thì Start-Process báo lỗi
    [$code, $msg] = powershell("Start-Process -FilePath '" . str_replace("'", "''", $win) . "' -Verb RunAs", 60);
    if ($code !== 0) {
        $hint = stripos($msg, 'cancel') !== false ? 'Đã hủy hộp thoại UAC.'
            : 'Lỗi khi xin quyền Administrator (antivirus chặn?). Có thể chạy tay: chuột phải ' . $win . ' → Run as administrator.';
        return ['ok' => false, 'out' => $hint . ($msg !== '' ? "\n" . $msg : '')];
    }
    return ['ok' => true, 'out' => 'Đã gửi yêu cầu. Bấm "Có" trong hộp thoại UAC của Windows; cửa sổ cmd sẽ báo kết quả.'];
}
