<?php
declare(strict_types=1);

/* Dev Portal: danh sách mọi dự án trong thư mục projects (Laravel, WordPress, Vue/React/Next/Nuxt,
 * PHP, web tĩnh, Node…), domain nginx tương ứng và dev server đang chạy. */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

function projectsBase(): string
{
    global $HOME;
    return cfg('projects_dir') !== '' ? cfg('projects_dir') : "$HOME/workspace/projects";
}

/** Thư mục có dấu hiệu là một dự án. */
function isProject(string $d): bool
{
    foreach (['artisan', 'composer.json', 'package.json', 'wp-load.php', 'wp-config.php', 'index.php', 'index.html', '.git', 'go.mod', 'pyproject.toml', 'requirements.txt'] as $f) {
        if (file_exists("$d/$f")) {
            return true;
        }
    }
    return false;
}

/** Nhận diện loại dự án: [mã, nhãn, phiên bản framework, thư mục public]. */
function projectType(string $d): array
{
    $pkg = is_file("$d/package.json") ? (json_decode((string) @file_get_contents("$d/package.json"), true) ?: []) : [];
    $deps = array_merge($pkg['dependencies'] ?? [], $pkg['devDependencies'] ?? []);
    $ver = static fn (string $k): ?string => isset($deps[$k]) ? ltrim((string) $deps[$k], '^~>=') : null;
    if (is_file("$d/artisan")) {
        $v = null;
        if (is_file("$d/composer.lock") && preg_match('/"name":\s*"laravel\/framework",\s*"version":\s*"v?([^"]+)"/', (string) file_get_contents("$d/composer.lock"), $m)) {
            $v = $m[1];
        }
        return ['laravel', 'Laravel', $v, 'public'];
    }
    if (is_file("$d/wp-load.php") || is_file("$d/wp-config.php")) {
        $v = preg_match("/\\\$wp_version\s*=\s*'([^']+)'/", (string) @file_get_contents("$d/wp-includes/version.php"), $m) ? $m[1] : null;
        return ['wordpress', 'WordPress', $v, '.'];
    }
    foreach (['next' => 'Next.js', 'nuxt' => 'Nuxt', '@angular/core' => 'Angular', 'svelte' => 'Svelte', 'vue' => 'Vue', 'react' => 'React'] as $k => $label) {
        if (isset($deps[$k])) {
            return ['js', $label . (isset($deps['vite']) ? ' + Vite' : ''), $ver($k), 'dist'];
        }
    }
    if ($pkg) {
        return ['node', 'Node.js', null, 'dist'];
    }
    if (is_file("$d/composer.json") || is_file("$d/index.php") || is_file("$d/public/index.php")) {
        return ['php', 'PHP', null, is_dir("$d/public") ? 'public' : '.'];
    }
    if (is_file("$d/index.html") || is_file("$d/public/index.html")) {
        return ['static', 'HTML tĩnh', null, is_file("$d/index.html") ? '.' : 'public'];
    }
    // monorepo: thư mục con là dự án (vd. backend Laravel + frontend Vue)
    $parts = [];
    foreach (scandir($d) ?: [] as $c) {
        if ($c[0] !== '.' && is_dir("$d/$c") && isProject("$d/$c") && count($parts) < 6) {
            $t = projectType("$d/$c");
            $parts[$c] = $t[1];
        }
    }
    if ($parts) {
        return ['mono', 'Nhiều phần: ' . implode(', ', array_map(static fn ($k, $v) => "$k ($v)", array_keys($parts), $parts)), null, '.'];
    }
    if (is_file("$d/go.mod")) {
        return ['other', 'Go', null, '.'];
    }
    if (is_file("$d/pyproject.toml") || is_file("$d/requirements.txt")) {
        return ['other', 'Python', null, '.'];
    }
    return ['other', 'Khác', null, '.'];
}

/** Cổng đang nghe theo tiến trình của user này: pid => [cổng]. */
function listeningPorts(): array
{
    $r = [];
    foreach (explode("\n", sh('ss -ltnpH')) as $l) {
        if (preg_match('/:(\d+)\s+\S+\s+users:\(\((.*)\)\)/', $l, $m)) {
            preg_match_all('/pid=(\d+)/', $m[2], $pm);
            foreach ($pm[1] as $pid) {
                $r[(int) $pid][] = (int) $m[1];
            }
        }
    }
    return $r;
}

/** Dev server (Vite, Next, artisan serve…) đang chạy trong thư mục dự án: đường dẫn => [[port, lệnh]]. */
function devServers(array $paths): array
{
    $r = [];
    foreach (listeningPorts() as $pid => $ports) {
        $cwd = (string) @readlink("/proc/$pid/cwd");
        if ($cwd === '') {
            continue;
        }
        foreach ($paths as $p) {
            if ($cwd === $p || str_starts_with($cwd, $p . '/')) {
                $cmd = trim(str_replace("\0", ' ', (string) @file_get_contents("/proc/$pid/cmdline")));
                foreach (array_unique($ports) as $port) {
                    $r[$p][$port] = ['port' => $port, 'cmd' => mb_strimwidth($cmd, 0, 80, '…')];
                }
                break;
            }
        }
    }
    return array_map('array_values', $r);
}

/** Domain nginx trỏ vào dự án (root nằm trong thư mục dự án, hoặc khối wildcard có $site). */
function projectDomains(string $path, string $name, array $servers): array
{
    $doms = [];
    foreach ($servers as $s) {
        $root = (string) ($s['root'] ?? '');
        if ($root === '') {
            continue;
        }
        $wild = array_filter($s['names'], static fn ($n) => str_starts_with($n, '~'));
        if ($wild && str_contains($root, '$site')) {
            $r = str_replace('$site', $name, $root);
            if ($r === $path || str_starts_with($r, $path . '/')) {
                $doms[$name . '.' . SITE_TLD] = $s['file'];
            }
            continue;
        }
        $real = realpath($root) ?: $root;
        if ($real === $path || str_starts_with($real, $path . '/')) {
            foreach ($s['names'] as $n) {
                if ($n !== '_' && !str_starts_with($n, '~')) {
                    $doms[$n] = $s['file'];
                }
            }
        }
    }
    return $doms;
}

/** Thư mục nhóm (con trực tiếp của thư mục dự án mà bản thân không phải dự án), vd. laravel, vuejs. */
function projectGroups(): array
{
    $base = projectsBase();
    $r = [];
    foreach (is_dir($base) ? (scandir($base) ?: []) : [] as $a) {
        if ($a[0] !== '.' && is_dir("$base/$a") && !is_link("$base/$a") && !isProject("$base/$a")) {
            $r[] = $a;
        }
    }
    return $r;
}

/** Toàn bộ dự án (tối đa 2 cấp: projects/<nhóm>/<dự án> hoặc projects/<dự án>). */
function projects(): array
{
    $base = projectsBase();
    $found = [];
    foreach (is_dir($base) ? (scandir($base) ?: []) : [] as $a) {
        $da = "$base/$a";
        if ($a[0] === '.' || !is_dir($da)) {
            continue;
        }
        if (isProject($da)) {
            $found[] = [$a, '', $da];
            continue;
        }
        // thư mục nhóm (laravel/, vuejs/…): mọi thư mục con đều tính là dự án
        foreach (scandir($da) ?: [] as $b) {
            $db = "$da/$b";
            if ($b[0] !== '.' && is_dir($db)) {
                $found[] = [$b, $a, $db];
            }
        }
        if (count($found) > 300) {
            break;
        }
    }
    $servers = nginxServers();
    $paths = array_map(static fn ($f) => realpath($f[2]) ?: $f[2], $found);
    $dev = devServers($paths);
    $items = [];
    foreach ($found as $i => [$name, $group, $dir]) {
        $path = $paths[$i];
        [$type, $label, $ver, $pub] = projectType($dir);
        $branch = null;
        if (is_dir("$dir/.git")) {
            $head = trim((string) @file_get_contents("$dir/.git/HEAD"));
            $branch = str_starts_with($head, 'ref: refs/heads/') ? substr($head, 16) : substr($head, 0, 8);
        }
        $items[] = [
            'name'    => $name,
            'group'   => $group,
            'path'    => $dir,
            'type'    => $type,
            'label'   => $label,
            'version' => $ver,
            'public'  => $pub,
            'branch'  => $branch,
            'domains' => projectDomains($path, $name, $servers),
            'dev'     => $dev[$path] ?? [],
            'key'     => metricSafe($name),
        ];
    }
    usort($items, static fn ($x, $y) => [$x['group'], $x['name']] <=> [$y['group'], $y['name']]);
    // domain không thuộc dự án nào (phpMyAdmin, portal…)
    $owned = [];
    foreach ($items as $it) {
        $owned += $it['domains'];
    }
    $other = [];
    foreach ($servers as $s) {
        foreach ($s['names'] as $n) {
            if ($n !== '_' && $n !== '' && !str_starts_with($n, '~') && !isset($owned[$n])) {
                $other[] = ['domain' => $n, 'file' => $s['file'], 'root' => $s['root'], 'proxy' => $s['proxy']];
            }
        }
    }
    return ['base' => $base, 'items' => $items, 'other' => $other, 'groups' => projectGroups()];
}
