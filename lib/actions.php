<?php
declare(strict_types=1);

/* Dev Portal: xử lý thao tác ghi (POST ?act=...). */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

function sedEsc(string $s): string
{
    return addcslashes($s, '\\&|/');
}

function handleAct(string $act, array $in): never
{
    global $HOME;
    $str = static fn (string $k): string => trim((string) ($in[$k] ?? ''));

    switch ($act) {
        case 'service':
            $unit = $str('unit');
            $action = $str('action');
            if (!preg_match('/^(nginx|mysql|redis-server|php[78]\.[0-9]-fpm)$/', $unit)) {
                fail('dịch vụ không hợp lệ');
            }
            if (!in_array($action, ['start', 'stop', 'restart', 'reload', 'enable', 'disable'], true)) {
                fail('hành động không hợp lệ');
            }
            // restart/stop php-fpm hoặc nginx sẽ cắt đứt chính request này, nên chạy nền
            if (in_array($action, ['start', 'stop', 'restart'], true) && preg_match('/^(nginx|php)/', $unit)) {
                [$id, $err] = startRootJob(['service', $action, $unit]);
                $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);
            }
            out(devctl(['service', $action, $unit], 60));

        case 'nginx-test':
            out(devctl(['nginx-test'], 30));

        case 'apt':
            $action = $str('action');
            if (!in_array($action, ['update', 'upgrade'], true)) {
                fail('hành động không hợp lệ');
            }
            [$id, $err] = startRootJob(['apt-' . $action]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        /* ----- Site ----- */
        case 'site-create':
            $name = $str('name');
            $type = $str('type');
            if (!preg_match(RE_SITE_NEW, $name)) {
                fail('Tên site: chữ thường, số và dấu "-" (tối đa 41 ký tự), không dùng "_".');
            }
            $vite = ['vite-vue' => 'vue', 'vite-react' => 'react', 'vite-vue-ts' => 'vue-ts', 'vite-react-ts' => 'react-ts'];
            if (!in_array($type, ['laravel', 'php', 'git', 'wordpress'], true) && !isset($vite[$type])) {
                fail('loại site không hợp lệ');
            }
            // Laravel/PHP nằm trong thư mục site wildcard (*.localhost tự có domain); loại khác vào nhóm đã chọn
            $wild = in_array($type, ['laravel', 'php'], true);
            $group = $str('group');
            if ($wild) {
                $base = sitesBase();
            } else {
                if ($group !== '' && !in_array($group, projectGroups(), true)) {
                    fail('nhóm thư mục không hợp lệ');
                }
                $base = projectsBase() . ($group !== '' ? "/$group" : '');
            }
            if (!is_dir($base) && !@mkdir($base, 0755, true)) {
                fail("không tạo được thư mục $base");
            }
            $dir = "$base/$name";
            if (file_exists($dir)) {
                fail('Site đã tồn tại.');
            }
            $dbName = str_replace('-', '_', $name);
            $createDb = !empty($in['create_db']) && !isset($vite[$type]);
            if ($createDb && ($e = createDb($dbName)) !== null) {
                fail('Không tạo được database: ' . $e);
            }
            $ver = $str('php');
            $warn = '';
            if ($ver !== '' && $ver !== 'default') {
                if (!preg_match(RE_VER, $ver)) {
                    fail('phiên bản PHP không hợp lệ');
                }
                $r = devctl(['php-map', 'set', $name, $ver], 60);
                if (!$r['ok']) {
                    $warn = 'Chưa đặt được PHP ' . $ver . ' cho site: ' . $r['out'];
                }
            }
            $hosts = hostsAuto($name . '.' . SITE_TLD) ? null : 'Add-Content C:\\Windows\\System32\\drivers\\etc\\hosts "127.0.0.1 ' . $name . '.' . SITE_TLD . '"';
            $domainNote = $wild ? '' : 'Dự án nằm ngoài thư mục site wildcard: vào "Dự án & site" bấm "Tạo domain" để có ' . $name . '.' . SITE_TLD . '.';

            if ($type === 'php') {
                if (!@mkdir("$dir/public", 0755, true)) {
                    fail('không tạo được thư mục site');
                }
                file_put_contents("$dir/public/index.php", "<?php\necho '" . $name . " OK - PHP ' . PHP_VERSION;\n");
                // domain mới phải có trong chứng chỉ (wildcard *.localhost không được TLS chấp nhận)
                $cj = $wild ? certAutoJob([$name . '.' . SITE_TLD]) : null;
                out(['ok' => true, 'created' => $name, 'job' => $cj, 'hosts' => $hosts, 'warn' => $warn, 'url' => 'https://' . $name . '.' . SITE_TLD]);
            }

            $q = static fn (string $s): string => escapeshellarg($s);
            $script = 'cd ' . $q($base) . "\n";
            if ($type === 'laravel') {
                $script .= 'composer create-project --no-interaction --prefer-dist laravel/laravel ' . $q($name) . "\n";
                $script .= 'cd ' . $q($name) . "\n";
                $script .= 'sed -i ' . $q('s|^APP_URL=.*|APP_URL=https://' . $name . '.' . SITE_TLD . '|') . " .env\n";
                if ($createDb) {
                    $exprs = [
                        '^#? ?DB_CONNECTION=.*' => 'DB_CONNECTION=mysql',
                        '^#? ?DB_HOST=.*'       => 'DB_HOST=' . MYSQL_HOST,
                        '^#? ?DB_PORT=.*'       => 'DB_PORT=' . MYSQL_PORT,
                        '^#? ?DB_DATABASE=.*'   => 'DB_DATABASE=' . $dbName,
                        '^#? ?DB_USERNAME=.*'   => 'DB_USERNAME=' . MYSQL_USER,
                        '^#? ?DB_PASSWORD=.*'   => 'DB_PASSWORD=' . MYSQL_PASS,
                    ];
                    $args = '';
                    foreach ($exprs as $pat => $rep) {
                        $args .= ' -e ' . $q('s|' . $pat . '|' . sedEsc($rep) . '|');
                    }
                    $script .= 'sed -i -E' . $args . " .env\n";
                }
                $title = "Tạo site Laravel $name";
            } elseif ($type === 'wordpress') {
                $script .= "tmp=\$(mktemp -d)\necho 'Tải WordPress mới nhất…'\n"
                    . "curl -fsSL https://wordpress.org/latest.tar.gz | tar xz -C \"\$tmp\"\n"
                    . 'mv "$tmp/wordpress" ' . $q($name) . "\nrmdir \"\$tmp\"\ncd " . $q($name) . "\n"
                    . "cp wp-config-sample.php wp-config.php\n"
                    . 'WPDB=' . $q($createDb ? $dbName : $dbName) . ' WPU=' . $q(MYSQL_USER) . ' WPP=' . $q(MYSQL_PASS) . ' WPH=' . $q(MYSQL_HOST)
                    . ' php -r ' . $q('$f="wp-config.php";$s=file_get_contents($f);'
                        . '$s=str_replace(["database_name_here","username_here","password_here","\'localhost\'"],[getenv("WPDB"),getenv("WPU"),getenv("WPP"),"\'".getenv("WPH")."\'"],$s);'
                        . '$s=preg_replace_callback("/put your unique phrase here/",fn()=>bin2hex(random_bytes(32)),$s);'
                        . 'file_put_contents($f,$s);') . "\n"
                    . "echo 'wp-config.php: database " . $dbName . ", salt ngẫu nhiên'\n";
                $title = "Tạo WordPress $name";
            } elseif (isset($vite[$type])) {
                $script .= 'CI=true npm create vite@latest ' . $q($name) . ' -- --template ' . $vite[$type] . " --no-interactive </dev/null\n"
                    . 'cd ' . $q($name) . "\nnpm install\n";
                $title = "Tạo dự án Vite ($vite[$type]) $name";
            } else {
                $url = $str('git_url');
                if ($url === '' || $url[0] === '-' || !preg_match('#^(https://|git@)[A-Za-z0-9._~:/@%+=?&\#-]+$#', $url)) {
                    fail('URL git không hợp lệ (dùng https://... hoặc git@host:repo)');
                }
                $script .= 'git clone -- ' . $q($url) . ' ' . $q($name) . "\n";
                $script .= 'cd ' . $q($name) . "\n";
                // tự nhận diện: composer, npm/pnpm/yarn, .env, APP_KEY
                $script .= "if [ -f composer.json ]; then composer install --no-interaction; fi\n";
                $script .= "if [ ! -f .env ] && [ -f .env.example ]; then cp .env.example .env; fi\n";
                $script .= "if [ -f artisan ] && grep -q '^APP_KEY=\\s*$' .env 2>/dev/null; then php artisan key:generate --no-interaction; fi\n";
                $script .= "if [ -f package.json ]; then\n"
                    . "  if [ -f pnpm-lock.yaml ] && command -v pnpm >/dev/null; then pnpm install\n"
                    . "  elif [ -f yarn.lock ] && command -v yarn >/dev/null; then yarn install\n"
                    . "  else npm install; fi\nfi\n";
                $title = "Clone $name từ git";
            }
            $script .= 'echo "✔ Xong: ' . $name . ' (' . $base . '/' . $name . ')"' . ($domainNote !== '' ? "\necho " . $q($domainNote) : '');
            if ($wild && ($cs = certAddScript([$name . '.' . SITE_TLD])) !== null) {
                $script .= "\necho\necho 'Thêm " . $name . '.' . SITE_TLD . " vào chứng chỉ HTTPS…'\n(\n" . $cs . ")";
            }
            $id = startUserJob($title, $script);
            out(['ok' => true, 'job' => $id, 'hosts' => $hosts, 'warn' => $warn, 'url' => 'https://' . $name . '.' . SITE_TLD, 'note' => $domainNote]);

        case 'site-trash':
            $name = $str('name');
            $dir = sitesBase() . '/' . $name;
            if (!preg_match(RE_SITE_ANY, $name) || !is_dir($dir) || is_link($dir)) {
                fail('site không hợp lệ');
            }
            $trash = "$HOME/.devportal/trash";
            if (!is_dir($trash)) {
                @mkdir($trash, 0700, true);
            }
            $dest = $trash . '/' . $name . '-' . date('Ymd-His');
            if (!@rename($dir, $dest)) {
                fail('Không chuyển được vào thùng rác (kiểm tra quyền thư mục).');
            }
            devctl(['php-map', 'unset', $name], 60);
            out(['ok' => true, 'out' => "Đã chuyển vào $dest\nKhôi phục bằng cách mv lại. Database (nếu có) vẫn còn, xóa ở tab Database."]);

        case 'site-chown':
            $name = $str('name');
            if (!preg_match(RE_SITE_ANY, $name)) {
                fail('tên site không hợp lệ');
            }
            out(devctl(['chown-site', $name], 300));

        case 'site-php':
            $name = $str('name');
            $ver = $str('version');
            if (!preg_match(RE_SITE_ANY, $name) || !is_dir(sitesBase() . '/' . $name)) {
                fail('site không hợp lệ');
            }
            if ($ver === 'default') {
                out(devctl(['php-map', 'unset', $name], 60));
            }
            if (!preg_match(RE_VER, $ver)) {
                fail('phiên bản PHP không hợp lệ');
            }
            out(devctl(['php-map', 'set', $name, $ver], 60));

        /* ----- Database ----- */
        case 'db-create':
            $e = createDb($str('name'));
            $e === null ? out(['ok' => true, 'out' => 'Đã tạo database ' . $str('name')]) : fail($e);

        case 'db-drop':
            $name = $str('name');
            if (!preg_match(RE_DB, $name) || in_array(strtolower($name), ['mysql', 'sys', 'information_schema', 'performance_schema'], true)) {
                fail('không được xóa database này');
            }
            if ($str('confirm') !== $name) {
                fail('Tên xác nhận không khớp.');
            }
            try {
                pdo()->exec('DROP DATABASE `' . $name . '`');
                out(['ok' => true, 'out' => "Đã xóa database $name"]);
            } catch (Throwable $e) {
                fail($e->getMessage());
            }

        case 'db-backup':
            $name = $str('name');
            if (!preg_match(RE_DB, $name)) {
                fail('tên database không hợp lệ');
            }
            $file = $HOME . '/backup/' . $name . '-' . date('Ymd-His') . '.sql';
            $script = 'mkdir -p ' . escapeshellarg($HOME . '/backup') . "\n"
                . 'MYSQL_PWD=' . escapeshellarg(MYSQL_PASS) . ' mysqldump -h ' . escapeshellarg(MYSQL_HOST)
                . ' -P ' . (int) MYSQL_PORT . ' -u ' . escapeshellarg(MYSQL_USER)
                . ' --single-transaction --routines --triggers ' . escapeshellarg($name)
                . ' > ' . escapeshellarg($file) . "\n"
                . 'echo "✔ Đã lưu: ' . $file . ' ($(du -h ' . escapeshellarg($file) . ' | cut -f1))"';
            out(['ok' => true, 'job' => startUserJob("Sao lưu database $name", $script)]);

        /* ----- PHP ----- */
        case 'php-install':
            $ver = $str('version');
            if (!preg_match(RE_VER, $ver) || !in_array($ver, PHP_VERSIONS, true)) {
                fail('phiên bản PHP không hợp lệ');
            }
            [$id, $err] = startRootJob(['php-install', $ver]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        case 'php-default':
            $ver = $str('version');
            if (!preg_match(RE_VER, $ver)) {
                fail('phiên bản PHP không hợp lệ');
            }
            out(devctl(['php-default', $ver], 90));

        case 'php-ini':
            $ver = $str('version');
            $key = $str('key');
            $val = $str('value');
            if (!preg_match(RE_VER, $ver) || !in_array($key, PHP_INI_KEYS, true) || !preg_match('#^[A-Za-z0-9._/-]{1,32}$#', $val)) {
                fail('giá trị không hợp lệ');
            }
            [$id, $err] = startRootJob(['php-ini', $ver, $key, $val]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        case 'php-ext':
            $ver = $str('version');
            $action = $str('action');
            $ext = $str('ext');
            if (!preg_match(RE_VER, $ver) || !in_array($action, ['install', 'remove'], true) || !array_key_exists($ext, PHP_EXT)) {
                fail('tham số không hợp lệ');
            }
            [$id, $err] = startRootJob(['php-ext', $ver, $action, $ext]);
            $id !== null ? out(['ok' => true, 'job' => $id]) : fail($err);

        /* ----- Node (fnm) ----- */
        case 'node':
            $action = $str('action');
            $ver = $str('version');
            if (binpath('fnm') === null) {
                fail('Chưa cài fnm. Cài: curl -fsSL https://fnm.vercel.app/install | bash');
            }
            if (!in_array($action, ['install', 'default'], true) || !preg_match('/^(lts-latest|latest|\d{1,2}(\.\d{1,3}){0,2})$/', $ver)) {
                fail('tham số không hợp lệ');
            }
            $q = escapeshellarg($ver);
            $script = $action === 'install'
                ? "fnm install $q\necho \"✔ Đã cài Node $ver\""
                : "fnm default $q\necho \"✔ Node mặc định = $ver\"";
            out(['ok' => true, 'job' => startUserJob("Node $action $ver", $script)]);

        /* ----- Cảnh báo ----- */
        case 'alert-ack':
            $id = (int) ($in['id'] ?? 0);
            $id > 0 && alertAck($id) ? out(['ok' => true]) : fail('cảnh báo không tồn tại hoặc đã đóng');

        case 'toast':
            $on = !empty($in['on']);
            settingsSave(['toast' => $on]) ? out(['ok' => true, 'toast' => $on]) : fail('không ghi được ' . settingsPath());

        case 'toast-test':
            toastNotify('Dev Portal', 'Thông báo thử: cảnh báo sẽ hiện như thế này.')
                ? out(['ok' => true, 'out' => 'Đã gửi. Nếu không thấy, kiểm tra Settings → System → Notifications của Windows (mục Windows PowerShell).'])
                : fail('Không chạy được powershell.exe (interop của WSL tắt, hoặc systemd --user chưa chạy).');

        /* ----- Cấu hình nginx (ghi qua devctl: kiểm tra, sao lưu, nginx -t, hoàn tác) ----- */
        case 'hosts-add':
            $d = $in['domains'] ?? [];
            out(hostsElevate(is_array($d) ? array_map('strval', $d) : []));

        case 'proc':
            $action = $str('action');
            if ($action === 'stop') {
                out(procStop($str('unit')));
            }
            if ($action === 'forget') {
                out(procForget($str('unit')));
            }
            if ($action === 'restart') {
                $p = projectByPath($str('path'));
                if ($p === null) {
                    fail('dự án không hợp lệ');
                }
                procStop(taskUnit($p, $str('task')));
                out(procStart($str('path'), $str('task')));
            }
            if ($action === 'start') {
                out(procStart($str('path'), $str('task')));
            }
            fail('hành động không hợp lệ');

        case 'port-kill':
            out(portKill((int) ($in['port'] ?? 0), (int) ($in['pid'] ?? 0), $str('sig')));

        case 'du-scan':
            $path = $str('path');
            if ($path !== '' && projectByPath($path) === null) {
                fail('dự án không hợp lệ');
            }
            $script = 'php ' . escapeshellarg(dirname(__DIR__) . '/du.php') . ($path !== '' ? ' ' . escapeshellarg($path) : '');
            out(['ok' => true, 'job' => startUserJob('Quét dung lượng' . ($path !== '' ? ' ' . basename($path) : ''), $script)]);

        case 'du-clean':
            [$cmd, $label] = duCleanCmd($str('path'), $str('rel'));
            if ($cmd === null) {
                fail($label);
            }
            $script = "echo '\$ " . str_replace("'", '', $cmd) . "'\n$cmd\necho; echo 'Quét lại dung lượng…'\n"
                . 'php ' . escapeshellarg(dirname(__DIR__) . '/du.php') . ' ' . escapeshellarg($str('path'));
            out(['ok' => true, 'job' => startUserJob("Dọn $label · " . basename($str('path')), $script)]);

        case 'cache-clean':
            $defs = duCacheDefs();
            $id = $str('id');
            if (!isset($defs[$id])) {
                fail('cache không hợp lệ');
            }
            $script = "echo '\$ " . str_replace("'", '', $defs[$id][2]) . "'\n{$defs[$id][2]}\n"
                . 'php ' . escapeshellarg(dirname(__DIR__) . '/du.php') . ' --caches';
            out(['ok' => true, 'job' => startUserJob('Dọn ' . $defs[$id][0], $script)]);

        /* ----- Laravel ----- */
        case 'artisan':
            $app = laravelApp($str('id'));
            if ($app === null) {
                fail('ứng dụng không hợp lệ');
            }
            $script = artisanScript($app, $str('cmd'));
            if ($script === null) {
                fail('lệnh artisan không có trong danh sách cho phép');
            }
            out(['ok' => true, 'job' => startUserJob('php artisan ' . $str('cmd') . ' · ' . $app['name'], $script)]);

        case 'env-save':
            $app = laravelApp($str('id'));
            if ($app === null) {
                fail('ứng dụng không hợp lệ');
            }
            out(envSave($app, (string) ($in['content'] ?? ''), (int) ($in['mtime'] ?? 0)));

        case 'env-example':
            $app = laravelApp($str('id'));
            if ($app === null || is_file($app['path'] . '/.env') || !is_file($app['path'] . '/.env.example')) {
                fail('không tạo được .env (đã có .env hoặc thiếu .env.example)');
            }
            if (!copy($app['path'] . '/.env.example', $app['path'] . '/.env')) {
                fail('không ghi được .env');
            }
            out(['ok' => true, 'out' => 'Đã tạo .env từ .env.example. Nhớ chạy key:generate nếu APP_KEY trống.']);

        /* ----- Git, mở thư mục, chứng chỉ ----- */
        case 'git-fetch':
            $path = $str('path');
            if (openablePath($path) === null || gitInfo($path) === null) {
                fail('không phải repo git của dự án');
            }
            out(['ok' => true, 'job' => startUserJob('git fetch · ' . basename($path), gitFetchScript($path))]);

        case 'open-explorer':
            out(openExplorer($str('path')));

        case 'open-terminal':
            out(openTerminal($str('path')));

        case 'cert-regen':
            $st = certStatus();
            if (!$st['mkcert']) {
                fail('chưa cài mkcert');
            }
            $extra = array_values(array_intersect(array_map('strval', (array) ($in['extra'] ?? [])), $st['uncovered']));
            // giữ các SAN cũ ngoài bộ mặc định để không làm mất domain đang dùng
            $keep = array_values(array_filter($st['sans'], static fn ($s) => preg_match(RE_HOST, strtolower($s)) && $s !== 'localhost'));
            out(['ok' => true, 'job' => startUserJob('Tạo lại chứng chỉ mkcert', (string) certRegenScript(array_merge($keep, $extra)))]);

        /* ----- Database nâng cao ----- */
        case 'db-restore':
            $script = dbRestoreScript($str('file'), $str('db'));
            if ($script === null) {
                fail('file hoặc tên database không hợp lệ');
            }
            out(['ok' => true, 'job' => startUserJob('Khôi phục ' . $str('db') . ' từ ' . basename($str('file')), $script)]);

        case 'db-backup-auto':
            try {
                $dbs = autoBackupTargets();
            } catch (Throwable $e) {
                fail('MySQL: ' . $e->getMessage());
            }
            if (!$dbs) {
                fail('Chưa chọn database nào (Cài đặt → Tự sao lưu database).');
            }
            out(['ok' => true, 'job' => startUserJob('Sao lưu ' . count($dbs) . ' database (theo cài đặt)', autoBackupScript($dbs))]);

        case 'backup-delete':
            $f = backupPath($str('file'));
            if ($f === null) {
                fail('file không hợp lệ');
            }
            out(['ok' => @unlink($f), 'out' => 'Đã xóa ' . basename($f)]);

        case 'slow-set':
            out(slowSet(!empty($in['on']), (float) ($in['long'] ?? 1), !empty($in['noindex'])));

        case 'slow-clear':
            out(slowClear());

        case 'nginx-check':
        case 'nginx-save':
            $dir = $str('dir');
            $name = $str('name');
            $content = (string) ($in['content'] ?? '');
            if (nginxPath($dir, $name) === null) {
                fail('Tên file không hợp lệ (conf.d cần đuôi .conf).');
            }
            if ($content === '' || strlen($content) > 65536) {
                fail('Nội dung trống hoặc lớn hơn 64 KB.');
            }
            if ($act === 'nginx-save' && isset($in['mtime']) && is_file("/etc/nginx/$dir/$name")
                && (int) $in['mtime'] !== (int) filemtime("/etc/nginx/$dir/$name")) {
                fail('File đã bị sửa ở nơi khác kể từ lúc bạn mở. Tải lại rồi sửa tiếp.');
            }
            $content = str_replace("\r\n", "\n", $content);
            if (!str_ends_with($content, "\n")) {
                $content .= "\n";
            }
            $r = devctlIn(['nginx-conf', $act === 'nginx-save' ? 'save' : 'check', $dir, $name], $content, 60);
            if ($act === 'nginx-save' && $r['ok']) {
                $r['certJob'] = certAutoJob();   // domain mới trong file vừa lưu → thêm vào chứng chỉ
            }
            out($r);

        case 'nginx-toggle':
        case 'nginx-delete':
            $dir = $str('dir');
            $name = $str('name');
            if (nginxPath($dir, $name) === null) {
                fail('tên file không hợp lệ');
            }
            out(devctl(['nginx-conf', $act === 'nginx-toggle' ? 'toggle' : 'delete', $dir, $name], 60));

        case 'nginx-restore':
            $dir = $str('dir');
            $name = $str('name');
            $b = $str('backup');
            if (nginxPath($dir, $name) === null || !preg_match('/^[A-Za-z0-9._-]+\.\d{8}-\d{6}$/', $b)) {
                fail('tham số không hợp lệ');
            }
            out(devctl(['nginx-conf', 'restore', $dir, $name, $b], 60));

        /* ----- Cài đặt ----- */
        case 'settings':
            $patch = [];
            foreach ((array) ($in['general'] ?? []) as $k => $x) {
                if (!isset(SETTINGS_SCHEMA[$k])) {
                    continue;
                }
                $n = cfgNormalize($k, $x);
                if ($n === null) {
                    [$def, $a, $b, $label] = SETTINGS_SCHEMA[$k];
                    fail("Giá trị không hợp lệ: $label" . (is_int($def) ? " (từ $a đến $b)" : ''));
                }
                $patch[$k] = $n;
            }
            if (isset($in['alerts']) && is_array($in['alerts'])) {
                $patch['alerts'] = alertRulesDiff(alertRules($in['alerts']));
            }
            settingsSave($patch) ? out(['ok' => true, 'out' => 'Đã lưu. Collector áp dụng từ lượt chạy kế tiếp (≤ 1 phút).'])
                                 : fail('không ghi được ' . settingsPath());

        case 'settings-reset':
            $f = settingsPath();
            if (is_file($f) && !@rename($f, $f . '.bak')) {
                fail('không đổi tên được ' . $f);
            }
            out(['ok' => true, 'out' => "Đã về mặc định. Bản cũ lưu ở $f.bak"]);

        case 'store-compact':
            try {
                $r = storeCompact();
                out(['ok' => true, 'out' => sprintf('Từ %.1f MB còn %.1f MB, bỏ %d số liệu không còn dùng.',
                    $r['before'] / 1048576, $r['after'] / 1048576, $r['metrics_removed'])]);
            } catch (Throwable $e) {
                fail($e->getMessage());
            }

        default:
            fail('hành động không tồn tại', 404);
    }
}
