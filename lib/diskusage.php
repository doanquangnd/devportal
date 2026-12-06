<?php
declare(strict_types=1);

/* Dev Portal: dung lượng từng dự án (node_modules, vendor, build, log…) và cache dùng chung.
 * Quét bằng du ở chế độ nền (du.php), kết quả lưu ~/.devportal/du.json.
 * Dọn chỉ chấp nhận thư mục được nhận diện lại phía server (tên trong danh sách cho phép,
 * không qua symlink, nằm trong một dự án đã biết). */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

/** Thư mục nặng: tên => [loại, nhãn, điều kiện]. */
const DU_KINDS = [
    'deps'  => 'Thư viện (cài lại được)',
    'build' => 'Bản build / cache build',
    'logs'  => 'Log',
    'cache' => 'Cache của framework',
    'git'   => 'Lịch sử git',
];

function duPath(): string
{
    global $HOME;
    return "$HOME/.devportal/du.json";
}

/**
 * Nhận diện một thư mục trong dự án. Trả về null nếu không phải thư mục "nặng" đã biết.
 * @return array{kind:string, label:string, clean:?string, note:?string}|null
 */
function duClassify(string $proj, string $rel): ?array
{
    $full = "$proj/$rel";
    $base = basename($rel);
    $parent = dirname($full);
    $ignored = static function () use ($proj, $rel): bool {
        if (!is_dir("$proj/.git")) {
            return false;
        }
        exec('git -C ' . escapeshellarg($proj) . ' check-ignore -q ' . escapeshellarg($rel) . ' 2>/dev/null', $o, $code);
        return $code === 0;
    };
    switch (true) {
        case $base === 'node_modules' && is_file("$parent/package.json"):
        case $base === 'vendor' && is_file("$parent/composer.json"):
            $how = $base === 'vendor' ? 'composer install' : pkgManager($parent) . ' install';
            $label = $base === 'vendor' ? 'vendor (composer)' : 'node_modules';
            // nằm sâu (vd. vendor riêng của plugin): có thể được commit sẵn, chỉ dọn khi git bỏ qua
            if (substr_count($rel, '/') >= 2 && !$ignored()) {
                return ['kind' => 'deps', 'label' => $label, 'clean' => null, 'note' => 'không nằm trong .gitignore: có thể là thư viện commit sẵn'];
            }
            return ['kind' => 'deps', 'label' => $label, 'clean' => 'rm', 'note' => 'cài lại: ' . $how . (substr_count($rel, '/') ? ' (trong ' . dirname($rel) . ')' : '')];
        case in_array($base, ['.venv', 'venv'], true) && is_file("$full/pyvenv.cfg"):
            return ['kind' => 'deps', 'label' => 'Python venv', 'clean' => 'rm', 'note' => 'tạo lại: python3 -m venv ' . $base];
        case in_array($base, ['.next', '.nuxt', '.output', '.svelte-kit', '.angular', '.turbo', '.parcel-cache', '.vite'], true):
            return ['kind' => 'build', 'label' => $base, 'clean' => 'rm', 'note' => 'tự tạo lại khi chạy dev/build'];
        case in_array($base, ['dist', 'build', 'target', 'coverage', 'out'], true) && !str_contains($rel, '/'):
        case in_array($base, ['dist', 'build', 'target', 'coverage', 'out'], true) && substr_count($rel, '/') === 1 && (is_file("$parent/package.json") || is_file("$parent/Cargo.toml")):
            $ig = $ignored();
            return ['kind' => 'build', 'label' => $base, 'clean' => $ig ? 'rm' : null,
                    'note' => $ig ? 'trong .gitignore: build lại được' : 'không nằm trong .gitignore: không cho dọn từ portal'];
        case $rel === 'storage/logs' || str_ends_with($rel, '/storage/logs'):
            return is_file(dirname($parent) . '/artisan')
                ? ['kind' => 'logs', 'label' => 'storage/logs', 'clean' => 'logs', 'note' => 'xóa các file *.log'] : null;
        case $rel === 'storage/framework/views' || str_ends_with($rel, '/storage/framework/views'):
            return ['kind' => 'cache', 'label' => 'view đã biên dịch', 'clean' => 'views', 'note' => 'như php artisan view:clear'];
        case $rel === 'storage/framework/cache/data' || str_ends_with($rel, '/storage/framework/cache/data'):
            return ['kind' => 'cache', 'label' => 'cache (file)', 'clean' => 'empty', 'note' => 'như php artisan cache:clear (driver file)'];
        case $rel === 'wp-content/cache':
            return ['kind' => 'cache', 'label' => 'cache WordPress', 'clean' => 'empty', 'note' => 'plugin cache tự tạo lại'];
        case $base === '.git' && $rel === '.git':
            return ['kind' => 'git', 'label' => '.git', 'clean' => 'gc', 'note' => 'git gc: nén lại, không mất lịch sử'];
    }
    return null;
}

/** du -k cho một dự án (tối đa 4 cấp), lấy tổng và các thư mục nặng (không lồng nhau). */
function duProject(array $p): array
{
    $path = $p['path'];
    $out = [];
    exec('timeout 300 nice -n 10 du -k -x --max-depth=4 ' . escapeshellarg($path) . ' 2>/dev/null', $out);
    $sizes = [];
    foreach ($out as $l) {
        if (preg_match('/^(\d+)\t(.+)$/', $l, $m)) {
            $sizes[$m[2]] = (int) $m[1];
        }
    }
    $total = $sizes[$path] ?? 0;
    $paths = array_keys($sizes);
    sort($paths);
    $items = [];
    $taken = [];
    foreach ($paths as $f) {
        if (!str_starts_with($f, $path . '/') || is_link($f)) {
            continue;
        }
        $rel = substr($f, strlen($path) + 1);
        foreach ($taken as $t) {
            if (str_starts_with($rel, $t . '/')) {
                continue 2; // nằm trong một thư mục nặng đã lấy (vd. node_modules/x/node_modules)
            }
        }
        $c = duClassify($path, $rel);
        if ($c !== null) {
            $taken[] = $rel;
            if ($sizes[$f] >= 64 || $c['kind'] === 'logs') {
                $items[] = ['rel' => $rel, 'kb' => $sizes[$f]] + $c;
            }
        }
    }
    usort($items, static fn ($a, $b) => $b['kb'] <=> $a['kb']);
    return ['path' => $path, 'name' => $p['name'], 'group' => $p['group'], 'label' => $p['label'],
            'kb' => $total, 'items' => $items, 'ts' => time()];
}

/** Cache dùng chung trong $HOME: id => [nhãn, đường dẫn, lệnh dọn]. */
function duCacheDefs(): array
{
    global $HOME;
    $rm = static fn (string $p): string => 'rm -rf -- ' . escapeshellarg($p);
    return [
        'npm'        => ['npm cache', "$HOME/.npm/_cacache", 'npm cache clean --force'],
        'pnpm'       => ['pnpm store', "$HOME/.local/share/pnpm/store", 'pnpm store prune'],
        'yarn'       => ['yarn cache', "$HOME/.cache/yarn", 'yarn cache clean'],
        'composer'   => ['composer cache', "$HOME/.cache/composer", 'composer clear-cache'],
        'pip'        => ['pip cache', "$HOME/.cache/pip", $rm("$HOME/.cache/pip")],
        'go'         => ['Go build cache', "$HOME/.cache/go-build", $rm("$HOME/.cache/go-build")],
        'typescript' => ['TypeScript (VS Code tải types)', "$HOME/.cache/typescript", $rm("$HOME/.cache/typescript")],
        'playwright' => ['Trình duyệt Playwright', "$HOME/.cache/ms-playwright", $rm("$HOME/.cache/ms-playwright")],
        'jobs'       => ['Log tác vụ của Dev Portal', "$HOME/.devportal/jobs", 'find ' . escapeshellarg("$HOME/.devportal/jobs") . ' -type f -name "*.log" -mtime +7 -delete'],
    ];
}

function duCaches(): array
{
    $r = [];
    foreach (duCacheDefs() as $id => [$label, $path, $cmd]) {
        if (!is_dir($path)) {
            continue;
        }
        $o = [];
        exec('timeout 120 nice -n 10 du -sk -x ' . escapeshellarg($path) . ' 2>/dev/null', $o);
        $r[] = ['id' => $id, 'label' => $label, 'path' => $path, 'cmd' => $cmd,
                'kb' => (int) (preg_match('/^(\d+)/', $o[0] ?? '', $m) ? $m[1] : 0)];
    }
    usort($r, static fn ($a, $b) => $b['kb'] <=> $a['kb']);
    return $r;
}

/** Quét (toàn bộ hoặc một dự án) và ghi du.json. Chạy từ du.php (CLI). */
function duScan(?string $only = null): array
{
    $data = json_decode((string) @file_get_contents(duPath()), true) ?: ['projects' => []];
    $byPath = [];
    foreach ($data['projects'] ?? [] as $x) {
        $byPath[$x['path']] = $x;
    }
    $list = projects()['items'];
    $new = [];
    foreach ($list as $p) {
        if ($only === null || $p['path'] === $only) {
            fwrite(STDOUT, "quét {$p['path']}\n");
            $new[$p['path']] = duProject($p);
        } elseif (isset($byPath[$p['path']])) {
            $new[$p['path']] = $byPath[$p['path']];
        }
    }
    $data = [
        'ts'       => $only === null ? time() : ($data['ts'] ?? time()),
        'base'     => projectsBase(),
        'projects' => array_values($new),
        'caches'   => duCaches(),
    ];
    $tmp = duPath() . '.tmp';
    file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    rename($tmp, duPath());
    return $data;
}

function duRead(): array
{
    $d = json_decode((string) @file_get_contents(duPath()), true);
    $df = diskInfo('/');
    return ['ok' => true, 'scanned' => is_array($d), 'data' => $d, 'disk' => $df,
            'running' => duRunning()];
}

function duRunning(): bool
{
    $f = dirname(duPath()) . '/du.lock';
    $h = @fopen($f, 'c');
    if (!$h) {
        return false;
    }
    $free = flock($h, LOCK_EX | LOCK_NB);
    if ($free) {
        flock($h, LOCK_UN);
    }
    fclose($h);
    return !$free;
}

/** Lệnh shell dọn một thư mục đã nhận diện lại (null nếu không hợp lệ). */
function duCleanCmd(string $proj, string $rel): array
{
    $p = projectByPath($proj);
    if ($p === null) {
        return [null, 'dự án không hợp lệ'];
    }
    if (!preg_match('#^[A-Za-z0-9._@-]+(/[A-Za-z0-9._@-]+){0,4}$#', $rel) || preg_match('#(^|/)\.\.?(/|$)#', $rel)) {
        return [null, 'đường dẫn không hợp lệ'];
    }
    $full = $p['path'] . '/' . $rel;
    if (!is_dir($full) || realpath($full) !== (realpath($p['path']) . '/' . $rel)) {
        return [null, 'thư mục không tồn tại hoặc đi qua symlink'];
    }
    $c = duClassify($p['path'], $rel);
    if ($c === null || $c['clean'] === null) {
        return [null, 'thư mục này không được dọn từ portal'];
    }
    $q = escapeshellarg($full);
    $cmd = match ($c['clean']) {
        'rm'    => "rm -rf -- $q",
        'logs'  => "find $q -maxdepth 1 -type f -name '*.log' -print -delete",
        'views' => "find $q -maxdepth 1 -type f -name '*.php' -delete",
        'empty' => "find $q -mindepth 1 -delete",
        'gc'    => 'git -C ' . escapeshellarg($p['path']) . ' gc --prune=now',
    };
    return [$cmd, $c['label']];
}
