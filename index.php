<?php
declare(strict_types=1);

/* =====================================================================
 *  DEV PORTAL (bản điều khiển) - quản lý môi trường dev trong WSL2
 *  - Xem: hệ thống, dịch vụ, cổng, MySQL, Redis, PHP, Node, site.
 *  - Làm: start/stop dịch vụ, tạo/xóa site, database, PHP (cài, mặc định,
 *    php.ini, extension, PHP theo từng site), Node, log, cập nhật apt.
 *  Thao tác cần root đi qua /usr/local/bin/devctl (danh sách lệnh cố định).
 *  Chỉ truy cập được từ localhost; mọi thao tác ghi cần token chống CSRF.
 * ===================================================================== */


define('DEVPORTAL', 1);
require __DIR__ . '/lib/bootstrap.php';
require __DIR__ . '/lib/probes.php';
require __DIR__ . '/lib/actions.php';
require __DIR__ . '/lib/store.php';
require __DIR__ . '/lib/sitemon.php';
require __DIR__ . '/lib/alerts.php';
require __DIR__ . '/lib/nginx.php';
require __DIR__ . '/lib/projects.php';
require __DIR__ . '/lib/hosts.php';
require __DIR__ . '/lib/procs.php';
require __DIR__ . '/lib/diskusage.php';
require __DIR__ . '/lib/laravel.php';
require __DIR__ . '/lib/workspace.php';
require __DIR__ . '/lib/dbtools.php';

/* ---------- Chỉ cho phép từ chính máy này, đúng tên host ---------- */
if (PHP_SAPI !== 'cli') {
    if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
        http_response_code(403);
        exit('Forbidden');
    }
    $hostHeader = strtolower((string) preg_replace('/:\d+$/', '', (string) ($_SERVER['HTTP_HOST'] ?? '')));
    if (!in_array($hostHeader, PORTAL_HOSTS, true)) {
        http_response_code(403);
        exit('Host không hợp lệ (chống DNS rebinding). Hãy mở bằng https://' . PORTAL_HOST);
    }
}
/* ---------- API đọc (GET ?part=...) ---------- */
$part = $_GET['part'] ?? '';
if ($part !== '') {
    switch ($part) {
        case 'live':
            out([
                'time'     => time(),
                'system'   => systemInfo(),
                'services' => services(),
                'ports'    => ports(),
                'mysql'    => mysqlInfo(),
                'redis'    => redisInfo(),
                // từ collector (mẫu mới nhất): CPU %, kích thước VHDX
                'metrics'  => storeLatest(['cpu.pct', 'vhdx.size', 'vhdx.alloc', 'win.vmmem', 'win.total', 'win.used']),
                'collector' => storeLastTs(),
                'alerts'   => alertsOpen(),
            ]);
        case 'static':
            out([
                'ctl'      => ctlReady(),
                'versions' => serviceVersions(),
                'php'      => phpRuntimes(),
                'node'     => nodeInfo(),
                'tools'    => tools(),
                'sites'    => sites(),
                'logs'     => logSources(),
            ]);
        case 'history':
            out(storeHistory(explode(',', (string) ($_GET['m'] ?? '')), (string) ($_GET['range'] ?? '1h')));
        case 'alerts':
            out([
                'ok'      => true,
                'open'    => alertsOpen(),
                'history' => alertsHistory(100),
                'rules'   => alertRules(),
                'sev'     => ALERT_SEV,
                'toast'   => cfg('toast'),
            ]);
        case 'settings':
            $general = [];
            foreach (SETTINGS_SCHEMA as $k => [$def, $a, $b, $label]) {
                $general[$k] = ['value' => cfg($k), 'default' => $def, 'min' => is_int($def) ? $a : null,
                                'max' => is_int($def) ? $b : null, 'label' => $label, 'type' => get_debug_type($def)];
            }
            out([
                'ok'       => true,
                'general'  => $general,
                'alerts'   => alertRules(),
                'defaults' => ALERT_DEFAULTS,
                'sev'      => ALERT_SEV,
                'store'    => storeStats(),
                'vhdx'     => is_file(storePath()) ? kvGet('vhdx.path') : null,
                'file'     => settingsPath(),
            ]);
        case 'projects':
            out(projects());
        case 'nginx':
            out(['ok' => true, 'files' => nginxConfFiles(), 'ctl' => ctlReady(),
                 'validator' => is_file('/usr/local/lib/devportal/nginx-validate.pl')]);
        case 'nginx-file':
            $p = nginxPath((string) ($_GET['dir'] ?? ''), (string) ($_GET['name'] ?? ''));
            if ($p === null || !is_file($p)) {
                fail('file không hợp lệ');
            }
            out(['ok' => true, 'content' => (string) file_get_contents($p), 'mtime' => (int) filemtime($p)]);
        case 'nginx-backups':
            $r = devctl(['nginx-conf', 'backups', (string) ($_GET['dir'] ?? ''), (string) ($_GET['name'] ?? '')], 20);
            $items = [];
            foreach ($r['ok'] ? explode("\n", $r['out']) : [] as $l) {
                if (preg_match('/^(\S+)\t(\d+)$/', $l, $m)) {
                    $items[] = ['file' => $m[1], 'size' => (int) $m[2]];
                }
            }
            out(['ok' => $r['ok'], 'items' => $items, 'error' => $r['ok'] ? null : $r['out']]);
        case 'hosts':
            out(hostsCheck());
        case 'procs':
            out(procsOverview());
        case 'proc-log':
            out(procLog((string) ($_GET['unit'] ?? '')));
        case 'ports':
            out(portsDetail());
        case 'du':
            out(duRead());
        case 'laravel':
            out(['ok' => true, 'apps' => laravelApps(), 'cmds' => array_map(static fn ($c) => ['label' => $c[1], 'confirm' => $c[2], 'args' => implode(' ', $c[0])], ARTISAN_CMDS)]);
        case 'laravel-env':
        case 'laravel-log':
            $app = laravelApp((string) ($_GET['id'] ?? ''));
            if ($app === null) {
                fail('ứng dụng không hợp lệ');
            }
            out($part === 'laravel-env' ? envRead($app)
                : laravelLog($app, (string) ($_GET['file'] ?? ''), (string) ($_GET['level'] ?? ''), (string) ($_GET['q'] ?? '')));
        case 'git':
            out(projectsGit() + ['distro' => wslDistro(), 'editor' => cfg('editor')]);
        case 'certs':
            out(certStatus(($_GET['win'] ?? '') === '1'));
        case 'db-extra':
            out(['ok' => true, 'backups' => dbBackups(), 'dir' => backupDir(), 'slow' => slowStatus(),
                 'auto' => ['dbs' => cfg('backup_dbs'), 'hour' => cfg('backup_hour'), 'keep' => cfg('backup_keep'),
                            'last' => is_file(storePath()) ? kvGet('backup.day') : null]]);
        case 'sitestats':
            out(siteStats());
        case 'updates':
            out(updates());
        case 'job':
            out(jobStatus((string) ($_GET['id'] ?? '')));
        case 'log':
            out(readLog((string) ($_GET['src'] ?? ''), (int) ($_GET['n'] ?? 100)));
        default:
            fail('bad request', 400);
    }
}

$act = $_GET['act'] ?? '';
if ($act !== '') {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        fail('chỉ nhận POST', 405);
    }
    if (!hash_equals(portalToken(), (string) ($_SERVER['HTTP_X_PORTAL_TOKEN'] ?? ''))) {
        fail('Token không hợp lệ. Tải lại trang.', 403);
    }
    $origin = (string) ($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '' && !in_array(strtolower((string) parse_url($origin, PHP_URL_HOST)), PORTAL_HOSTS, true)) {
        fail('Origin không hợp lệ', 403);
    }
    $in = json_decode((string) file_get_contents('php://input'), true);
    handleAct($act, is_array($in) ? $in : []);
}
?><!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>window.DP_HOME = <?= json_encode($HOME, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG) ?>; window.DP_TLD = <?= json_encode(SITE_TLD) ?>; window.DP_CERT = <?= json_encode(CERT_NAME) ?>;</script>
<meta name="token" content="<?= htmlspecialchars(portalToken(), ENT_QUOTES) ?>">
<link rel="apple-touch-icon" sizes="180x180" href="/assets/img/apple-touch-icon.png">
<link rel="icon" type="image/png" sizes="32x32" href="/assets/img/favicon-32x32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/assets/img/favicon-16x16.png">
<link rel="manifest" href="/site.webmanifest">
<title>Dev Portal</title>
<script>/* áp màu đã chọn trước khi vẽ trang, tránh nháy */document.documentElement.dataset.theme = localStorage.getItem('dp.theme') || 'auto';</script>
<link rel="stylesheet" href="assets/vendor/uPlot.min.css">
<link rel="stylesheet" href="assets/app.css?v=<?= (int) @filemtime(__DIR__ . '/assets/app.css') ?>">
</head>
<body>
<aside class="sidebar" id="sidebar">
  <div class="brand"><span class="logo">DP</span><span>Dev Portal</span></div>
  <nav id="nav">
    <div class="navgroup">Giám sát</div>
      <a data-tab="overview" title="Tổng quan"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/></svg><span>Tổng quan</span></a>
    <div class="navgroup">Web</div>
      <a data-tab="sites" title="Dự án &amp; site"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg><span>Dự án &amp; site</span></a>
      <a data-tab="laravel" title="Laravel"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 3 8l9 5 9-5zM3 13l9 5 9-5M3 18l9 5 9-5" transform="scale(.92) translate(1 -1)"/></svg><span>Laravel</span></a>
      <a data-tab="nginx" title="Nginx"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v6H4zM4 14h16v6H4z"/><path d="M8 7h.01M8 17h.01"/></svg><span>Nginx</span></a>
      <a data-tab="procs" title="Tác vụ &amp; cổng"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17l6-6-6-6M12 19h8"/></svg><span>Tác vụ &amp; cổng</span></a>
      <a data-tab="services" title="Dịch vụ"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg><span>Dịch vụ</span></a>
    <div class="navgroup">Môi trường</div>
      <a data-tab="db" title="Database"><svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg><span>Database</span></a>
      <a data-tab="php" title="PHP &amp; Node"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 4l-4 16"/></svg><span>PHP &amp; Node</span></a>
    <div class="navgroup">Hệ thống</div>
      <a data-tab="logs" title="Log"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5"/></svg><span>Log</span></a>
      <a data-tab="disk" title="Dung lượng"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 12H2M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1zM6 16h.01M10 16h.01"/></svg><span>Dung lượng</span></a>
      <a data-tab="system" title="Gói apt"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg><span>Gói apt</span></a>
      <a data-tab="settings" title="Cài đặt"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg><span>Cài đặt</span></a>
  </nav>
  <div class="side-foot muted" id="host"></div>
</aside>
<div class="scrim" id="scrim" hidden></div>
<div class="content">
<header>
  <div class="top">
    <button type="button" class="menubtn" id="menubtn" aria-label="Mở menu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg></button>
    <h1 id="page-title">Tổng quan</h1>
    <div class="bar-actions">
      <span id="stamp">đang tải…</span>
      <label><input type="checkbox" id="auto" checked> <span>tự làm mới (<span id="poll-label">5s</span>)</span></label>
      <button id="reload">Làm mới</button>
    </div>
  </div>
</header>
<div id="alertbar" class="alertbar" role="status" hidden></div>

<main id="tab-overview" class="tab">
  <div class="banner" id="collector-note" hidden></div>
  <section class="card wide" id="c-alerts"><h2>Cảnh báo</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" aria-label="Chỉ số chính"><div class="kpis" id="kpis"><div class="muted">đang tải…</div></div></section>
  <section class="card wide">
    <div class="chart-head"><h2>Lịch sử</h2><div class="segs" id="ranges" role="group" aria-label="Khoảng thời gian"></div></div>
    <div class="charts">
      <figure class="chart" id="ch-cpu"><figcaption>CPU (%)</figcaption><div class="plot"></div></figure>
      <figure class="chart" id="ch-mem"><figcaption>RAM của WSL</figcaption><div class="plot"></div></figure>
      <figure class="chart" id="ch-svc"><figcaption>RAM theo dịch vụ</figcaption><div class="plot"></div></figure>
      <figure class="chart" id="ch-disk"><figcaption>Ổ đĩa: dữ liệu trong WSL và ext4.vhdx</figcaption><div class="plot"></div></figure>
      <figure class="chart" id="ch-mysql"><figcaption>MySQL: truy vấn mỗi giây</figcaption><div class="plot"></div></figure>
      <figure class="chart" id="ch-req"><figcaption>nginx: request mỗi phút theo site</figcaption><div class="plot"></div></figure>
      <figure class="chart" id="ch-ms"><figcaption>Thời gian phản hồi của site (health check)</figcaption><div class="plot"></div></figure>
    </div>
  </section>
  <section class="card wide" id="c-sitemon"><h2>Site</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-system"><h2>Hệ thống</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-ports"><h2>Cổng đang nghe</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-mysql"><h2>MySQL</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-redis"><h2>Redis</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-top"><h2>Tiến trình dùng nhiều RAM</h2><div class="muted">đang tải…</div></section>
</main>

<main id="tab-services" class="tab" hidden>
  <div class="banner" id="ctlwarn" hidden></div>
  <section class="card wide" id="c-services"><h2>Dịch vụ</h2><div class="muted">đang tải…</div></section>
  <section class="card wide"><h2>nginx</h2>
    <div class="actions"><button id="nginxTest">Kiểm tra cấu hình (nginx -t)</button></div>
  </section>
</main>

<main id="tab-sites" class="tab" hidden>
  <section class="card wide" id="c-hosts" hidden></section>
  <section class="card wide" id="c-projects"><h2>Dự án</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-certs" hidden></section>
  <section class="card wide"><h2>Tạo dự án mới</h2>
    <form class="form" id="siteForm">
      <input type="text" id="sf-name" placeholder="ten-site (chữ thường, số, -)" required pattern="[a-z0-9][a-z0-9\-]{0,40}">
      <select id="sf-type">
        <option value="laravel">Laravel (composer create-project)</option>
        <option value="php">PHP trống (public/index.php)</option>
        <option value="wordpress">WordPress (bản mới nhất + wp-config)</option>
        <option value="vite-vue">Vue + Vite</option>
        <option value="vite-vue-ts">Vue + Vite + TypeScript</option>
        <option value="vite-react">React + Vite</option>
        <option value="vite-react-ts">React + Vite + TypeScript</option>
        <option value="git">Clone từ git (tự cài composer/npm, .env)</option>
      </select>
      <select id="sf-group" title="Thư mục đặt dự án" style="display:none"><option value="">(thư mục gốc)</option></select>
      <input type="text" id="sf-git" placeholder="https://github.com/user/repo.git" style="display:none;min-width:300px">
      <select id="sf-php"></select>
      <label><input type="checkbox" id="sf-db" checked> tạo database</label>
      <button class="primary" type="submit">Tạo site</button>
    </form>
    <div class="muted" id="sf-note">Laravel và PHP trống nằm trong thư mục site wildcard nên có ngay domain <span class="mono">tên.<?= SITE_TLD ?></span>. Loại khác: bấm "Tạo domain" trong danh sách dự án sau khi tạo.</div>
  </section>
  <section class="card wide" id="c-sites"><h2>Site Laravel: PHP, quyền, log (<span id="sitesdir"></span>)</h2><div id="t-sites" class="muted">đang tải…</div></section>
</main>

<main id="tab-laravel" class="tab" hidden>
  <section class="card wide" id="c-lv-head"><h2>Laravel</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-lv-artisan"></section>
  <section class="card wide" id="c-lv-env"></section>
  <section class="card wide" id="c-lv-log"></section>
</main>

<main id="tab-procs" class="tab" hidden>
  <div class="banner" id="procs-note" hidden></div>
  <section class="card wide" id="c-units"><h2>Tác vụ đang chạy</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-unitlog" hidden>
    <div class="chart-head"><h2 id="ul-title">Log</h2>
      <div class="actions"><label><input type="checkbox" id="ul-follow" checked> tự cuộn</label>
        <button type="button" class="sm" id="ul-close">Đóng</button></div></div>
    <pre class="log" id="ul-out"></pre>
  </section>
  <section class="card wide" id="c-tasks"><h2>Chạy tác vụ của dự án</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-portlist"><h2>Cổng đang nghe</h2><div class="muted">đang tải…</div></section>
</main>

<main id="tab-disk" class="tab" hidden>
  <section class="card wide" id="c-du-sum"><h2>Dung lượng</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-du-projects"></section>
  <section class="card wide" id="c-du-caches"></section>
</main>

<main id="tab-db" class="tab" hidden>
  <section class="card wide"><h2>Tạo database</h2>
    <form class="form" id="dbForm">
      <input type="text" id="db-name" placeholder="ten_database" required pattern="[A-Za-z0-9_]{1,64}">
      <button class="primary" type="submit">Tạo</button>
    </form>
  </section>
  <section class="card wide" id="c-dbs"><h2>Database</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-db-backups"><h2>Sao lưu &amp; khôi phục</h2><div class="muted">đang tải…</div></section>
  <section class="card wide" id="c-db-slow"></section>
</main>

<main id="tab-php" class="tab" hidden>
  <section class="card wide"><h2>Cài thêm phiên bản PHP</h2>
    <form class="form" id="phpInstallForm"><select id="pi-ver"></select><button class="primary" type="submit">Cài đặt</button>
      <span class="muted">Cài qua PPA ondrej/php, tự đặt pool chạy bằng user của bạn.</span></form>
  </section>
  <section class="card wide" id="c-phpv"><h2>Các bản PHP</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-node"><h2>Node.js (fnm)</h2><div class="muted">đang tải…</div></section>
  <section class="card" id="c-tools"><h2>Công cụ</h2><div class="muted">đang tải…</div></section>
</main>

<main id="tab-logs" class="tab" hidden>
  <section class="card wide"><h2>Log</h2>
    <div class="form">
      <select id="lg-src"></select>
      <select id="lg-n"><option>100</option><option>200</option><option>500</option></select>
      <button id="lg-load" class="primary">Tải log</button>
      <label><input type="checkbox" id="lg-auto"> tự tải lại (5s)</label>
    </div>
    <pre class="log" id="lg-out">Chọn nguồn log rồi bấm “Tải log”.</pre>
  </section>
</main>

<main id="tab-system" class="tab" hidden>
  <section class="card wide"><h2>Cập nhật gói (apt)</h2>
    <div class="actions" style="margin-bottom:10px">
      <button id="aptUpdate">apt update</button>
      <button id="aptCheck">Kiểm tra gói cần nâng cấp</button>
      <button id="aptUpgrade" class="danger">apt upgrade</button>
    </div>
    <div id="upd" class="muted">Chưa kiểm tra.</div>
  </section>
</main>

<main id="tab-nginx" class="tab" hidden>
  <div class="banner" id="ngx-warn" hidden></div>
  <section class="card ngx-side"><div class="chart-head"><h2>File cấu hình</h2>
      <div class="actions"><button type="button" class="sm" id="ngx-reload">Tải lại</button><button type="button" class="sm primary" id="ngx-newbtn">+ Tạo mới</button></div></div>
    <div id="ngx-list" class="muted">đang tải…</div></section>
  <section class="card ngx-main" id="ngx-editor"><div class="muted">Chọn một file bên trái, hoặc tạo file mới.</div></section>
</main>

<main id="tab-settings" class="tab" hidden>
  <div id="settings-body" class="contents"><div class="muted">đang tải…</div></div>
</main>

<dialog id="ngx-new"></dialog>
</div><!-- .content -->

<dialog id="con">
  <div class="head"><b id="con-title"></b><button id="con-close">Đóng</button></div>
  <div id="con-extra"></div>
  <pre class="log" id="con-out"></pre>
  <div class="muted" id="con-status" style="margin-top:8px"></div>
</dialog>

<script type="module" src="assets/js/app.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/app.js') ?>"></script>
</body>
</html>
