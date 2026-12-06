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

/* ---------- Chỉ cho phép từ chính máy này, đúng tên host ---------- */
if (PHP_SAPI !== 'cli') {
    if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
        http_response_code(403);
        exit('Forbidden');
    }
    $hostHeader = strtolower((string) preg_replace('/:\d+$/', '', (string) ($_SERVER['HTTP_HOST'] ?? '')));
    if (!in_array($hostHeader, PORTAL_HOSTS, true)) {
        http_response_code(403);
        exit('Host không hợp lệ (chống DNS rebinding). Hãy mở bằng https://portal.test');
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
                'metrics'  => storeLatest(['cpu.pct', 'vhdx.size', 'vhdx.alloc']),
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
<meta name="token" content="<?= htmlspecialchars(portalToken(), ENT_QUOTES) ?>">
<title>Dev Portal</title>
<script>/* áp màu đã chọn trước khi vẽ trang, tránh nháy */document.documentElement.dataset.theme = localStorage.getItem('dp.theme') || 'auto';</script>
<link rel="stylesheet" href="assets/vendor/uPlot.min.css">
<link rel="stylesheet" href="assets/app.css?v=<?= (int) @filemtime(__DIR__ . '/assets/app.css') ?>">
</head>
<body>
<header>
  <div class="top">
    <h1>Dev Portal <small id="host"></small></h1>
    <div class="bar-actions">
      <span id="stamp">đang tải…</span>
      <label><input type="checkbox" id="auto" checked> <span>tự làm mới (<span id="poll-label">5s</span>)</span></label>
      <button id="reload">Làm mới</button>
    </div>
  </div>
  <nav id="nav">
    <a data-tab="overview">Tổng quan</a>
    <a data-tab="services">Dịch vụ</a>
    <a data-tab="sites">Site</a>
    <a data-tab="db">Database</a>
    <a data-tab="php">PHP &amp; Node</a>
    <a data-tab="logs">Log</a>
    <a data-tab="system">Hệ thống</a>
    <a data-tab="settings">Cài đặt</a>
  </nav>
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
  <section class="card wide"><h2>Tạo site mới</h2>
    <form class="form" id="siteForm">
      <input type="text" id="sf-name" placeholder="ten-site (chữ thường, số, -)" required pattern="[a-z0-9][a-z0-9\-]{0,40}">
      <select id="sf-type">
        <option value="laravel">Laravel (composer create-project)</option>
        <option value="php">PHP trống (public/index.php)</option>
        <option value="git">Clone từ git</option>
      </select>
      <input type="text" id="sf-git" placeholder="https://github.com/user/repo.git" style="display:none;min-width:300px">
      <select id="sf-php"></select>
      <label><input type="checkbox" id="sf-db" checked> tạo database</label>
      <button class="primary" type="submit">Tạo site</button>
    </form>
    <div class="muted" id="sf-note"></div>
  </section>
  <section class="card wide" id="c-sites"><h2>Site (<span id="sitesdir"></span>)</h2><div id="t-sites" class="muted">đang tải…</div></section>
</main>

<main id="tab-db" class="tab" hidden>
  <section class="card wide"><h2>Tạo database</h2>
    <form class="form" id="dbForm">
      <input type="text" id="db-name" placeholder="ten_database" required pattern="[A-Za-z0-9_]{1,64}">
      <button class="primary" type="submit">Tạo</button>
    </form>
  </section>
  <section class="card wide" id="c-dbs"><h2>Database</h2><div class="muted">đang tải…</div></section>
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

<main id="tab-settings" class="tab" hidden>
  <div id="settings-body" class="contents"><div class="muted">đang tải…</div></div>
</main>

<dialog id="con">
  <div class="head"><b id="con-title"></b><button id="con-close">Đóng</button></div>
  <div id="con-extra"></div>
  <pre class="log" id="con-out"></pre>
  <div class="muted" id="con-status" style="margin-top:8px"></div>
</dialog>

<script type="module" src="assets/js/app.js?v=<?= (int) @filemtime(__DIR__ . '/assets/js/app.js') ?>"></script>
</body>
</html>
