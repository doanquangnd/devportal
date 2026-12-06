<?php
declare(strict_types=1);

/* Dev Portal: cảnh báo theo ngưỡng (giai đoạn 4).
 *  - Collector gọi alertsRun() sau mỗi lượt đo.
 *  - Chống nhấp nháy: một điều kiện phải xấu N lượt liên tiếp mới mở cảnh báo ("for"),
 *    và tốt ALERT_CLEAR lượt liên tiếp mới đóng.
 *  - Ngưỡng mặc định ở ALERT_DEFAULTS, ghi đè được bằng ~/.devportal/settings.json → "alerts".
 *  - Thông báo toast trên Windows (tùy chọn, mặc định tắt): settings.json → "toast": true.
 */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const ALERT_CLEAR = 2;
const ALERT_SEV = ['crit' => 'Nghiêm trọng', 'warn' => 'Cảnh báo', 'info' => 'Thông tin'];

/* on: bật/tắt · sev: crit|warn|info · for: số lượt (phút) liên tiếp trước khi mở · các khóa khác là ngưỡng */
const ALERT_DEFAULTS = [
    'svc_down'    => ['on' => true,  'sev' => 'crit', 'for' => 2, 'label' => 'Dịch vụ (đang bật tự chạy) bị dừng'],
    'mysql_conn'  => ['on' => true,  'sev' => 'crit', 'for' => 2, 'label' => 'MySQL chạy nhưng không kết nối được'],
    'mem_high'    => ['on' => true,  'sev' => 'warn', 'for' => 5, 'pct' => 90, 'label' => 'RAM của WSL cao (%)'],
    'swap_high'   => ['on' => true,  'sev' => 'warn', 'for' => 5, 'pct' => 80, 'label' => 'Swap cao (%)'],
    'disk_high'   => ['on' => true,  'sev' => 'warn', 'for' => 1, 'pct' => 90, 'label' => 'Ổ đĩa trong WSL gần đầy (%)'],
    'vhdx_slack'  => ['on' => true,  'sev' => 'warn', 'for' => 1, 'gb' => 20, 'label' => 'ext4.vhdx lớn hơn dữ liệu thật (GB)'],
    'site_down'   => ['on' => true,  'sev' => 'crit', 'for' => 2, 'label' => 'Site không phản hồi hoặc trả 5xx (health check)'],
    'site_5xx'    => ['on' => true,  'sev' => 'warn', 'for' => 1, 'count' => 5, 'label' => 'Site trả nhiều 5xx (request/phút)'],
    'site_errors' => ['on' => true,  'sev' => 'warn', 'for' => 1, 'count' => 10, 'label' => 'Nhiều lỗi mới trong log Laravel (dòng/phút)'],
    'failed_jobs' => ['on' => true,  'sev' => 'warn', 'for' => 1, 'label' => 'Có job lỗi trong failed_jobs'],
    'no_worker'   => ['on' => false, 'sev' => 'info', 'for' => 5, 'label' => 'Site dùng queue nhưng không có worker'],
    'cert_expiry' => ['on' => true,  'sev' => 'warn', 'for' => 1, 'days' => 30, 'label' => 'Chứng chỉ mkcert sắp hết hạn (ngày)'],
];

/** Luật đã gộp mặc định + settings.json (chỉ nhận khóa và kiểu hợp lệ). */
function alertRules(?array $user = null): array
{
    $user ??= settings()['alerts'] ?? [];
    $user = is_array($user) ? $user : [];
    $rules = ALERT_DEFAULTS;
    foreach ($rules as $id => &$r) {
        $u = is_array($user[$id] ?? null) ? $user[$id] : [];
        foreach ($r as $k => $def) {
            if ($k === 'label' || !array_key_exists($k, $u)) {
                continue;
            }
            $x = $u[$k];
            if (is_bool($def) && is_bool($x)) {
                $r[$k] = $x;
            } elseif ($k === 'sev' && is_string($x) && isset(ALERT_SEV[$x])) {
                $r[$k] = $x;
            } elseif (is_int($def) && is_numeric($x) && $x >= 0 && $x <= 100000) {
                $r[$k] = (int) $x;
            }
        }
        $r['for'] = max(1, min(60, $r['for']));
    }
    return $rules;
}

/** Phần khác mặc định của bộ luật (để lưu gọn vào settings.json). */
function alertRulesDiff(array $rules): array
{
    $d = [];
    foreach (ALERT_DEFAULTS as $id => $def) {
        foreach ($def as $k => $x) {
            if ($k !== 'label' && isset($rules[$id][$k]) && $rules[$id][$k] !== $x) {
                $d[$id][$k] = $rules[$id][$k];
            }
        }
    }
    return $d;
}

function alertsSchema(): void
{
    store()->exec('CREATE TABLE IF NOT EXISTS alert (
        id INTEGER PRIMARY KEY, key TEXT NOT NULL, rule TEXT NOT NULL, sev TEXT NOT NULL,
        title TEXT NOT NULL, detail TEXT, value REAL,
        opened INTEGER NOT NULL, updated INTEGER NOT NULL, closed INTEGER, acked INTEGER)');
    store()->exec('CREATE INDEX IF NOT EXISTS alert_open ON alert (closed, key)');
}

/**
 * Đánh giá điều kiện từ số liệu vừa đo.
 * Trả về key => [rule, bad (true|false|null = chưa đo được lượt này), title, detail, value].
 * Key không có trong kết quả = điều kiện không còn áp dụng (tắt luật, gỡ dịch vụ, xóa site) → đóng ngay.
 */
function alertsEvaluate(array $v, array $ctx, array $rules): array
{
    $c = [];
    $add = static function (string $rule, string $entity, ?bool $bad, string $title, string $detail = '', ?float $value = null) use (&$c, $rules): void {
        if ($rules[$rule]['on']) {
            $c[$rule . ':' . $entity] = compact('rule', 'bad', 'title', 'detail', 'value');
        }
    };
    $gb = static fn (float $b): string => number_format($b / 1073741824, 1, ',', '.') . ' GB';

    foreach ($ctx['services'] ?? [] as $s) {
        if (!$s['installed'] || $s['enabled'] !== 'enabled') {
            continue; // dịch vụ cố ý tắt tự chạy thì không cảnh báo
        }
        $add('svc_down', $s['unit'], $s['state'] !== 'active', "Dịch vụ {$s['label']} đang dừng",
            "systemctl: {$s['state']}" . ($s['sub'] !== '' ? " ({$s['sub']})" : ''));
        if ($s['unit'] === 'mysql') {
            $add('mysql_conn', 'mysql', $s['state'] === 'active' ? ($v['mysql.up'] ?? 1) == 0 : false,
                'MySQL đang chạy nhưng không kết nối được', 'Kiểm tra MYSQL_USER / MYSQL_PASS và error log của MySQL');
        }
    }

    $pct = static fn (?float $a, ?float $b): ?float => ($a !== null && $b) ? $a / $b * 100 : null;
    $m = $pct($v['mem.used'] ?? null, $v['mem.total'] ?? null);
    if ($m !== null) {
        $add('mem_high', 'wsl', $m >= $rules['mem_high']['pct'], sprintf('RAM của WSL ở mức %.0f%%', $m), 'Ngưỡng ' . $rules['mem_high']['pct'] . '%', $m);
    }
    $sw = $pct($v['swap.used'] ?? null, $ctx['swap_total'] ?? null);
    if ($sw !== null) {
        $add('swap_high', 'wsl', $sw >= $rules['swap_high']['pct'], sprintf('Swap dùng %.0f%%', $sw), 'Ngưỡng ' . $rules['swap_high']['pct'] . '%', $sw);
    }
    $d = $pct($v['disk.used'] ?? null, $v['disk.total'] ?? null);
    if ($d !== null) {
        $add('disk_high', 'root', $d >= $rules['disk_high']['pct'], sprintf('Ổ đĩa trong WSL đã dùng %.0f%%', $d), 'Ngưỡng ' . $rules['disk_high']['pct'] . '%', $d);
    }
    $vh = $v['vhdx.alloc'] ?? $v['vhdx.size'] ?? null;
    if ($vh !== null && isset($v['disk.used'])) {
        $slack = $vh - $v['disk.used'];
        $add('vhdx_slack', 'vhdx', $slack >= $rules['vhdx_slack']['gb'] * 1073741824,
            'ext4.vhdx lớn hơn dữ liệu thật ' . $gb($slack),
            'File ' . $gb($vh) . ', dữ liệu ' . $gb($v['disk.used']) . '. Nên dọn rồi compact (yeucau.md, bước 3).', $slack);
    }

    foreach ($ctx['sites'] ?? [] as $n => $info) {
        $k = metricSafe($n);
        $code = $v["site.code.$k"] ?? null;
        $add('site_down', $n, $code === null ? null : ($code == 0 || $code >= 500),
            "Site $n " . ($code == 0 ? 'không phản hồi' : "trả HTTP $code"), "https://$n." . SITE_TLD . '/', $code);
        $s5 = $v["site.5xx.$k"] ?? null;
        $add('site_5xx', $n, $s5 === null ? ($ctx['nginx_ok'] ? false : null) : $s5 >= $rules['site_5xx']['count'],
            "Site $n trả " . (int) $s5 . ' lỗi 5xx trong 1 phút', 'Ngưỡng ' . $rules['site_5xx']['count'] . '/phút', $s5);
        $er = $v["site.err.$k"] ?? null;
        $add('site_errors', $n, $er === null ? null : $er >= $rules['site_errors']['count'],
            "Site $n ghi " . (int) $er . ' dòng lỗi mới trong log', 'Ngưỡng ' . $rules['site_errors']['count'] . '/phút. Xem tab Log.', $er);
        if ($info['failed_mysql']) {
            $fj = $v["site.failed.$k"] ?? null;
            $add('failed_jobs', $n, $fj === null ? null : $fj > 0, "Site $n có " . (int) $fj . ' job lỗi',
                'php artisan queue:failed để xem, queue:retry all hoặc queue:flush để xử lý', $fj);
        }
        if ($info['queue'] !== null && $info['queue'] !== 'sync') {
            $add('no_worker', $n, ($v["site.workers.$k"] ?? 0) == 0, "Site $n dùng queue {$info['queue']} nhưng không có worker",
                'Chạy: php artisan queue:work (hoặc horizon)');
        }
    }

    if (isset($ctx['cert']['days'])) {
        $add('cert_expiry', 'mkcert', $ctx['cert']['days'] <= $rules['cert_expiry']['days'],
            'Chứng chỉ *.' . SITE_TLD . ' còn ' . $ctx['cert']['days'] . ' ngày', 'Tạo lại bằng mkcert, rồi reload nginx', (float) $ctx['cert']['days']);
    }
    return $c;
}

/**
 * Cập nhật trạng thái cảnh báo. Trả về danh sách sự kiện [type: open|close, sev, title, detail].
 */
function alertsApply(array $cond, array $rules, int $now): array
{
    alertsSchema();
    $db = store();
    $state = kvGet('alert.state', []);
    $state = is_array($state) ? $state : [];
    $open = [];
    foreach ($db->query('SELECT id, key FROM alert WHERE closed IS NULL') as $r) {
        $open[$r['key']] = (int) $r['id'];
    }
    $events = [];
    $ins = $db->prepare('INSERT INTO alert (key, rule, sev, title, detail, value, opened, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    $upd = $db->prepare('UPDATE alert SET title = ?, detail = ?, value = ?, updated = ? WHERE id = ?');
    $cls = $db->prepare('UPDATE alert SET closed = ?, updated = ? WHERE id = ?');
    $titleOf = $db->prepare('SELECT sev, title FROM alert WHERE id = ?');

    $db->beginTransaction();
    try {
        foreach ($cond as $key => $c) {
            $st = $state[$key] ?? ['bad' => 0, 'ok' => 0];
            if ($c['bad'] === null) {
                $state[$key] = $st; // chưa đo lượt này: giữ nguyên
                continue;
            }
            if ($c['bad']) {
                $st = ['bad' => $st['bad'] + 1, 'ok' => 0];
                if (isset($open[$key])) {
                    $upd->execute([$c['title'], $c['detail'], $c['value'], $now, $open[$key]]);
                } elseif ($st['bad'] >= $rules[$c['rule']]['for']) {
                    $sev = $rules[$c['rule']]['sev'];
                    $ins->execute([$key, $c['rule'], $sev, $c['title'], $c['detail'], $c['value'], $now, $now]);
                    $events[] = ['type' => 'open', 'sev' => $sev, 'title' => $c['title'], 'detail' => $c['detail']];
                }
            } else {
                $st = ['bad' => 0, 'ok' => $st['ok'] + 1];
                if (isset($open[$key]) && $st['ok'] >= ALERT_CLEAR) {
                    $cls->execute([$now, $now, $open[$key]]);
                    $titleOf->execute([$open[$key]]);
                    $t = $titleOf->fetch(PDO::FETCH_ASSOC) ?: ['sev' => 'info', 'title' => $key];
                    $events[] = ['type' => 'close', 'sev' => $t['sev'], 'title' => $t['title'], 'detail' => ''];
                }
            }
            $state[$key] = $st;
        }
        // điều kiện không còn áp dụng: đóng ngay, bỏ trạng thái
        foreach ($open as $key => $id) {
            if (!isset($cond[$key])) {
                $cls->execute([$now, $now, $id]);
            }
        }
        $state = array_intersect_key($state, $cond);
        if (intdiv($now, 60) % 60 === 0) {
            $db->prepare('DELETE FROM alert WHERE closed IS NOT NULL AND closed < ?')->execute([$now - cfg('keep_alert_days') * 86400]);
        }
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
    kvSet('alert.state', $state);
    return $events;
}

/** Thông báo toast trên Windows qua powershell.exe (chạy nền, không chặn collector). */
function toastNotify(string $title, string $body): bool
{
    $ps = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
    if (!is_file($ps)) {
        return false;
    }
    $b64 = static fn (string $s): string => base64_encode($s); // chỉ ký tự [A-Za-z0-9+/=], an toàn trong lệnh
    $script = '$d={param($b)[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b))};'
        . '$t=& $d \'' . $b64($title) . '\';$m=& $d \'' . $b64($body) . '\';'
        . '[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]|Out-Null;'
        . '$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);'
        . '$n=$x.GetElementsByTagName(\'text\');$n.Item(0).AppendChild($x.CreateTextNode($t))|Out-Null;$n.Item(1).AppendChild($x.CreateTextNode($m))|Out-Null;'
        . '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(\'{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe\').Show([Windows.UI.Notifications.ToastNotification]::new($x))';
    $cmd = 'timeout 20 ' . escapeshellarg($ps) . ' -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command ' . escapeshellarg($script);
    shell_exec('setsid nohup ' . $cmd . ' >/dev/null 2>&1 </dev/null &');
    return true;
}

/** Collector gọi sau mỗi lượt đo. */
function alertsRun(array $v, array $ctx, int $now): array
{
    $rules = alertRules();
    $events = alertsApply(alertsEvaluate($v, $ctx, $rules), $rules, $now);
    if ($events && cfg('toast')) {
        $opened = array_values(array_filter($events, static fn ($e) => $e['type'] === 'open'));
        $closed = array_values(array_filter($events, static fn ($e) => $e['type'] === 'close'));
        if (count($opened) === 1) {
            toastNotify('Dev Portal: ' . ALERT_SEV[$opened[0]['sev']], $opened[0]['title']);
        } elseif ($opened) {
            toastNotify('Dev Portal: ' . count($opened) . ' cảnh báo mới', implode("\n", array_column(array_slice($opened, 0, 3), 'title')));
        }
        if ($closed && cfg('toast_resolved')) {
            toastNotify('Dev Portal: đã ổn trở lại', implode("\n", array_column(array_slice($closed, 0, 3), 'title')));
        }
    }
    return $events;
}

/** Cảnh báo đang mở (mới nhất trước). */
function alertsOpen(): array
{
    if (!is_file(storePath())) {
        return [];
    }
    try {
        alertsSchema();
        return store()->query("SELECT id, key, rule, sev, title, detail, opened, updated, acked FROM alert WHERE closed IS NULL
                               ORDER BY CASE sev WHEN 'crit' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, opened DESC")->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) {
        return [];
    }
}

/** Lịch sử cảnh báo đã đóng. */
function alertsHistory(int $limit = 100): array
{
    if (!is_file(storePath())) {
        return [];
    }
    try {
        alertsSchema();
        $st = store()->prepare('SELECT id, key, rule, sev, title, detail, opened, closed FROM alert WHERE closed IS NOT NULL ORDER BY closed DESC LIMIT ?');
        $st->execute([max(1, min(500, $limit))]);
        return $st->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) {
        return [];
    }
}

function alertAck(int $id): bool
{
    alertsSchema();
    $st = store()->prepare('UPDATE alert SET acked = ? WHERE id = ? AND closed IS NULL');
    $st->execute([time(), $id]);
    return $st->rowCount() > 0;
}
