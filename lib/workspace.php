<?php
declare(strict_types=1);

/* Dev Portal: trạng thái git từng dự án, mở dự án trong VS Code/Cursor/Explorer,
 * chứng chỉ mkcert (domain nào chưa được phủ, tạo lại chứng chỉ). */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

/* ---------- Git ---------- */

/** Trạng thái git của một thư mục: nhánh, upstream, ahead/behind, số file đổi, commit cuối. */
function gitInfo(string $dir): ?array
{
    if (!is_dir("$dir/.git") && !is_file("$dir/.git")) {
        return null;
    }
    $g = 'timeout 8 git -C ' . escapeshellarg($dir) . ' ';
    $st = [];
    exec($g . 'status --porcelain=v1 -b --untracked-files=normal 2>/dev/null', $st, $code);
    if ($code !== 0) {
        return ['ok' => false];
    }
    $head = array_shift($st) ?? '';
    $r = ['ok' => true, 'branch' => null, 'upstream' => null, 'ahead' => 0, 'behind' => 0,
          'changed' => 0, 'untracked' => 0, 'conflict' => 0, 'files' => []];
    if (preg_match('/^## (?:No commits yet on )?([^.\s]+(?:\.[^.\s]+)*?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/', $head, $m)) {
        $r['branch'] = $m[1];
        $r['upstream'] = $m[2] ?? null;
        if (preg_match('/ahead (\d+)/', $m[3] ?? '', $a)) {
            $r['ahead'] = (int) $a[1];
        }
        if (preg_match('/behind (\d+)/', $m[3] ?? '', $b)) {
            $r['behind'] = (int) $b[1];
        }
    }
    foreach ($st as $l) {
        $x = substr($l, 0, 2);
        if ($x === '??') {
            $r['untracked']++;
        } elseif (preg_match('/^(DD|AU|UD|UA|DU|AA|UU)$/', $x)) {
            $r['conflict']++;
        } else {
            $r['changed']++;
        }
        if (count($r['files']) < 30) {
            $r['files'][] = $l;
        }
    }
    $log = [];
    exec($g . "log -1 --format='%h%x09%ct%x09%an%x09%s' 2>/dev/null", $log);
    if ($log && count($p = explode("\t", $log[0], 4)) === 4) {
        $r['last'] = ['hash' => $p[0], 'ts' => (int) $p[1], 'author' => $p[2], 'subject' => mb_strimwidth($p[3], 0, 120, '…')];
    }
    // lần fetch gần nhất: ahead/behind chỉ đúng tới thời điểm đó
    $fh = "$dir/.git/FETCH_HEAD";
    $r['fetched'] = is_file($fh) ? (int) filemtime($fh) : null;
    return $r;
}

/** Git của mọi dự án (gồm phần con có .git riêng trong monorepo). */
function projectsGit(): array
{
    $r = [];
    foreach (projects()['items'] as $p) {
        $info = gitInfo($p['path']);
        if ($info === null && $p['type'] === 'mono') {
            foreach (scandir($p['path']) ?: [] as $c) {
                if ($c[0] !== '.' && ($sub = gitInfo($p['path'] . "/$c")) !== null) {
                    $r[$p['path']][$c] = $sub;
                }
            }
            continue;
        }
        if ($info !== null) {
            $r[$p['path']][''] = $info;
        }
    }
    return ['ok' => true, 'items' => $r];
}

/** git fetch nền cho một dự án (cập nhật ahead/behind). */
function gitFetchScript(string $dir): string
{
    return 'cd ' . escapeshellarg($dir) . "\nGIT_TERMINAL_PROMPT=0 timeout 60 git fetch --all --prune 2>&1\ngit status -sb | head -1";
}

/* ---------- Mở trong editor / Explorer ---------- */

/** Tên distro WSL (php-fpm không có biến WSL_DISTRO_NAME): suy ra từ wslpath -w /. */
function wslDistro(): ?string
{
    static $d = false;
    if ($d === false) {
        $d = getenv('WSL_DISTRO_NAME') ?: null;
        if ($d === null) {
            $w = trim(sh('wslpath -w / 2>/dev/null', 5));
            $d = preg_match('#^\\\\\\\\wsl(?:\.localhost|\$)\\\\([^\\\\]+)#', $w, $m) ? $m[1] : null;
        }
    }
    return $d;
}

/** Đường dẫn được phép mở: dự án hoặc thư mục con trực tiếp của dự án. */
function openablePath(string $path): ?string
{
    foreach (projects()['items'] as $p) {
        if ($path === $p['path'] || (dirname($path) === $p['path'] && is_dir($path) && !is_link($path) && basename($path)[0] !== '.')) {
            return $path;
        }
    }
    return null;
}

function openExplorer(string $path): array
{
    if (openablePath($path) === null) {
        return ['ok' => false, 'out' => 'đường dẫn không hợp lệ'];
    }
    $win = trim(sh('wslpath -w ' . escapeshellarg($path), 5));
    if (!str_starts_with($win, '\\\\')) {
        return ['ok' => false, 'out' => 'wslpath không chạy được (interop của WSL tắt?)'];
    }
    // explorer.exe luôn trả mã 1, không chờ
    winExec(['/mnt/c/Windows/explorer.exe', $win], 30, false);
    return ['ok' => true, 'out' => "Đã mở $win"];
}

/** wt.exe (Windows Terminal, alias trong %LOCALAPPDATA%\Microsoft\WindowsApps) nếu có. */
function windowsTerminal(): ?string
{
    $c = glob('/mnt/c/Users/*/AppData/Local/Microsoft/WindowsApps/wt.exe') ?: [];
    if (count($c) > 1) {   // nhiều tài khoản Windows: lấy của người đang dùng
        [, $la] = powershell('Write-Output $env:LOCALAPPDATA', 15);
        $mine = trim((string) shell_exec('wslpath -u ' . escapeshellarg(trim((string) strrchr("\n" . $la, "\n"))) . ' 2>/dev/null'));
        $c = array_values(array_filter($c, static fn ($f) => $mine !== '' && str_starts_with($f, $mine . '/'))) ?: $c;
    }
    return $c[0] ?? null;
}

/** Mở terminal (Windows Terminal, nếu không có thì cửa sổ wsl.exe) đứng sẵn ở thư mục dự án, trong WSL. */
function openTerminal(string $path): array
{
    if (openablePath($path) === null) {
        return ['ok' => false, 'out' => 'đường dẫn không hợp lệ'];
    }
    // wt dùng ';' để tách lệnh, cmd hiểu &|^…: chỉ nhận đường dẫn ký tự thường
    if (!preg_match('#^/[A-Za-z0-9 _./@+-]+$#', $path)) {
        return ['ok' => false, 'out' => 'đường dẫn có ký tự đặc biệt, hãy mở terminal bằng tay: ' . $path];
    }
    $distro = wslDistro();
    if ($distro === null || !preg_match('/^[A-Za-z0-9._-]+$/', $distro)) {
        return ['ok' => false, 'out' => 'không xác định được tên distro WSL'];
    }
    $wsl = ['wsl.exe', '-d', $distro, '--cd', $path];
    if ($wt = windowsTerminal()) {
        // -w 0: mở tab mới trong cửa sổ Windows Terminal gần nhất (chưa có thì tạo cửa sổ)
        winExec(array_merge([$wt, '-w', '0', 'new-tab', '--title', basename($path)], $wsl), 20, false);
        return ['ok' => true, 'out' => 'Đã mở Windows Terminal: ' . $path];
    }
    winExec(array_merge(['/mnt/c/Windows/System32/cmd.exe', '/c', 'start', '""'], $wsl), 20, false);
    return ['ok' => true, 'out' => 'Đã mở cửa sổ WSL (không thấy Windows Terminal): ' . $path];
}

/* ---------- Chứng chỉ mkcert ---------- */

/** Domain $d có nằm trong danh sách SAN không (wildcard chỉ phủ đúng một nhãn). */
function certCovers(array $sans, string $d): bool
{
    $d = strtolower($d);
    foreach ($sans as $s) {
        $s = strtolower($s);
        if ($s === $d) {
            return true;
        }
        // wildcard ngay dưới một nhãn (*.localhost, *.test) bị OpenSSL/Windows từ chối: không tính là phủ
        if (str_starts_with($s, '*.') && substr_count($s, '.') >= 2 && str_ends_with($d, substr($s, 1)) && !str_contains(substr($d, 0, -strlen($s) + 1), '.')) {
            return true;
        }
    }
    return false;
}

function certStatus(bool $checkWindows = false): array
{
    global $HOME;
    $f = "$HOME/.certs/" . CERT_NAME . '.pem';
    $r = ['ok' => true, 'path' => $f, 'key' => "$HOME/.certs/" . CERT_NAME . '-key.pem', 'mkcert' => binpath('mkcert') !== null,
          'caroot' => null, 'exists' => is_readable($f), 'sans' => [], 'uncovered' => []];
    if ($r['mkcert']) {
        $r['caroot'] = trim(sh('mkcert -CAROOT', 5)) ?: null;
    }
    if ($r['exists'] && function_exists('openssl_x509_parse')) {
        $c = @openssl_x509_parse((string) file_get_contents($f));
        if (is_array($c)) {
            foreach (explode(',', (string) ($c['extensions']['subjectAltName'] ?? '')) as $s) {
                $s = trim($s);
                if (str_starts_with($s, 'DNS:')) {
                    $r['sans'][] = substr($s, 4);
                } elseif (str_starts_with($s, 'IP Address:')) {
                    $r['sans'][] = substr($s, 11);
                }
            }
            $r['expires'] = (int) ($c['validTo_time_t'] ?? 0);
            $r['days'] = intdiv($r['expires'] - time(), 86400);
            $r['issuer'] = (string) ($c['issuer']['O'] ?? $c['issuer']['CN'] ?? '');
        }
    }
    foreach (array_keys(siteDomains()) as $d) {
        if (!certCovers($r['sans'], $d)) {
            $r['uncovered'][] = $d;
        }
    }
    if ($checkWindows && $r['caroot'] && is_file($r['caroot'] . '/rootCA.pem')) {
        $r['windows'] = certWindowsTrust($r['caroot'] . '/rootCA.pem');
    }
    return $r;
}

/** CA của mkcert (trong WSL) có nằm trong kho Root của Windows không (so dấu vân tay SHA1). */
function certWindowsTrust(string $ca): ?bool
{
    $fp = @openssl_x509_fingerprint((string) file_get_contents($ca), 'sha1');
    if (!$fp || !is_file(PS_EXE)) {
        return null;
    }
    $ps = "@(Get-ChildItem Cert:\\CurrentUser\\Root,Cert:\\LocalMachine\\Root | Where-Object Thumbprint -eq '" . strtoupper($fp) . "').Count";
    [, $out] = powershell($ps, 20);
    return preg_match('/(\d+)\s*$/', $out, $m) ? (int) $m[1] > 0 : null; // bỏ cảnh báo UNC của powershell
}

/** Lệnh tạo lại chứng chỉ: localhost + IP + từng domain (không dùng wildcard *.localhost: TLS từ chối), giữ bản cũ .bak. */
function certRegenScript(array $extra): ?string
{
    global $HOME;
    $names = ['localhost', '127.0.0.1', '::1'];
    foreach ($extra as $d) {
        if (preg_match(RE_HOST, $d)) {
            $names[] = $d;
        }
    }
    $names = array_values(array_unique($names));
    $c = "$HOME/.certs";
    $q = 'escapeshellarg';
    $n = CERT_NAME;
    return 'mkdir -p ' . $q($c) . "\ncd " . $q($c) . "\n"
        . "mkcert -cert-file $n.pem.new -key-file $n-key.pem.new " . implode(' ', array_map($q, $names)) . "\n"
        . "[ -f $n.pem ] && cp -p $n.pem $n.pem.bak && cp -p $n-key.pem $n-key.pem.bak\n"
        . "mv $n.pem.new $n.pem && mv $n-key.pem.new $n-key.pem\n"
        . "chmod 644 $n.pem; chmod 600 $n-key.pem\n"
        . "openssl x509 -in $n.pem -noout -ext subjectAltName -enddate\n"
        . 'echo "Reload nginx để dùng chứng chỉ mới…"' . "\n"
        . 'sudo -n ' . $q(DEVCTL) . " service reload nginx\n";
}

/**
 * Thêm vào chứng chỉ các domain đang dùng mà chưa được phủ (+ $more), giữ các SAN cũ.
 * $run = false: chỉ trả về đoạn script (để nối vào job khác); true: chạy job riêng, trả job id.
 * null = không cần làm gì (hoặc chưa cài mkcert).
 */
function certAddScript(array $more = []): ?string
{
    $st = certStatus();
    if (!$st['mkcert']) {
        return null;
    }
    $add = $st['uncovered'];
    foreach ($more as $d) {
        $d = strtolower((string) $d);
        if (preg_match(RE_HOST, $d) && !certCovers($st['sans'], $d)) {
            $add[] = $d;
        }
    }
    if (!$add) {
        return null;
    }
    $keep = array_filter($st['sans'], static fn ($s) => preg_match(RE_HOST, strtolower($s)) && $s !== 'localhost');
    return certRegenScript(array_merge($keep, $add));
}

function certAutoJob(array $more = []): ?string
{
    $s = certAddScript($more);
    return $s === null ? null : startUserJob('Thêm domain vào chứng chỉ mkcert', $s);
}
