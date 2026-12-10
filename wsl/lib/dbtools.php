<?php
declare(strict_types=1);

/* Dev Portal: database nâng cao — khôi phục từ file .sql/.sql.gz trong ~/backup, tự sao lưu theo lịch
 * (collector gọi, giữ N bản mỗi database), slow query log ghi vào bảng mysql.slow_log
 * (performance_schema đang tắt, file slow log chỉ user mysql đọc được). */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const RE_BACKUP_FILE = '/^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.sql(\.gz)?$/';

function backupDir(): string
{
    global $HOME;
    return "$HOME/backup";
}

/** File sao lưu: ~/backup/*.sql(.gz) và ~/backup/auto/*.sql.gz */
function dbBackups(): array
{
    $r = [];
    foreach (['', 'auto'] as $sub) {
        $d = backupDir() . ($sub !== '' ? "/$sub" : '');
        foreach (glob("$d/*.sql*") ?: [] as $f) {
            $n = basename($f);
            if (!is_file($f) || is_link($f) || !preg_match(RE_BACKUP_FILE, $n)) {
                continue;
            }
            $r[] = ['file' => ($sub !== '' ? "$sub/" : '') . $n, 'size' => (int) filesize($f), 'mtime' => (int) filemtime($f),
                    'db' => preg_match('/^([A-Za-z0-9_]+?)-\d{8}-\d{4,6}\.sql/', $n, $m) ? $m[1] : null, 'auto' => $sub !== ''];
        }
    }
    usort($r, static fn ($a, $b) => $b['mtime'] <=> $a['mtime']);
    return $r;
}

/** Đường dẫn file sao lưu đã kiểm tra (chỉ trong ~/backup hoặc ~/backup/auto). */
function backupPath(string $rel): ?string
{
    if (!preg_match('#^(auto/)?([^/]+)$#', $rel, $m) || !preg_match(RE_BACKUP_FILE, $m[2])) {
        return null;
    }
    $f = backupDir() . '/' . $rel;
    return is_file($f) && !is_link($f) ? $f : null;
}

function mysqlCli(string $bin): string
{
    return 'MYSQL_PWD=' . escapeshellarg(MYSQL_PASS) . ' ' . $bin . ' -h ' . escapeshellarg(MYSQL_HOST)
        . ' -P ' . (int) MYSQL_PORT . ' -u ' . escapeshellarg(MYSQL_USER);
}

/** Lệnh khôi phục: tạo database nếu chưa có, nạp file (giải nén nếu .gz), có thanh tiến độ nếu có pv. */
function dbRestoreScript(string $file, string $db): ?string
{
    if (($f = backupPath($file)) === null || !preg_match(RE_DB, $db)) {
        return null;
    }
    $q = escapeshellarg($f);
    $reader = str_ends_with($f, '.gz') ? "gzip -dc $q" : "cat $q";
    return 'echo "Nạp ' . basename($f) . ' ($(du -h ' . $q . ' | cut -f1)) vào ' . $db . '"' . "\n"
        . 'set -o pipefail' . "\n"
        . mysqlCli('mysql') . ' -e ' . escapeshellarg("CREATE DATABASE IF NOT EXISTS `$db` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci") . "\n"
        . "$reader | " . mysqlCli('mysql') . ' --default-character-set=utf8mb4 ' . escapeshellarg($db) . "\n"
        . 'echo "✔ Đã khôi phục ' . $db . ': $(' . mysqlCli('mysql') . ' -N -e '
        . escapeshellarg("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db'") . ') bảng"';
}

/** Danh sách database cần tự sao lưu theo cài đặt backup_dbs ('*' = tất cả). */
function autoBackupTargets(): array
{
    $want = cfg('backup_dbs');
    if ($want === '') {
        return [];
    }
    $all = [];
    foreach (pdo()->query("SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','performance_schema','mysql','sys')") as $r) {
        $all[] = $r[0];
    }
    if ($want === '*') {
        return $all;
    }
    return array_values(array_intersect(array_map('trim', explode(',', $want)), $all));
}

/** Script tự sao lưu + xóa bản cũ (giữ backup_keep bản mỗi database). */
function autoBackupScript(array $dbs): string
{
    $dir = backupDir() . '/auto';
    $keep = (int) cfg('backup_keep');
    $s = 'mkdir -p ' . escapeshellarg($dir) . "\nset -o pipefail\nts=$(date +%Y%m%d-%H%M)\n";
    foreach ($dbs as $db) {
        if (!preg_match(RE_DB, $db)) {
            continue;
        }
        $out = escapeshellarg($dir) . '/' . $db . '-$ts.sql.gz';
        $s .= mysqlCli('mysqldump') . ' --single-transaction --routines --triggers --no-tablespaces ' . escapeshellarg($db)
            . " | gzip -6 > $out && echo \"✔ $db → \$(du -h $out | cut -f1)\" || { echo \"✘ $db lỗi\"; rm -f $out; }\n";
        // giữ $keep bản mới nhất của database này
        $s .= 'ls -1t ' . escapeshellarg($dir) . '/' . $db . '-*.sql.gz 2>/dev/null | tail -n +' . ($keep + 1) . " | xargs -r rm -f --\n";
    }
    return $s;
}

/** Collector gọi mỗi phút: đến giờ hẹn và hôm nay chưa sao lưu thì chạy nền. */
function autoBackupMaybe(int $now): ?string
{
    if (cfg('backup_dbs') === '' || (int) date('G', $now) !== (int) cfg('backup_hour')) {
        return null;
    }
    $today = date('Y-m-d', $now);
    if (kvGet('backup.day') === $today) {
        return null;
    }
    kvSet('backup.day', $today);
    try {
        $dbs = autoBackupTargets();
    } catch (Throwable $e) {
        return null;
    }
    return $dbs ? startUserUnitJob('Tự sao lưu database (' . count($dbs) . ')', autoBackupScript($dbs)) : null;
}

/* ---------- Slow query log ---------- */
function slowStatus(): array
{
    try {
        $v = pdo()->query('SELECT @@slow_query_log, @@long_query_time, @@log_output, @@log_queries_not_using_indexes')->fetch(PDO::FETCH_NUM);
        $rows = [];
        if (str_contains((string) $v[2], 'TABLE')) {
            $q = "SELECT start_time, TIME_TO_SEC(query_time) + MICROSECOND(query_time)/1e6 AS secs, rows_sent, rows_examined, db,
                         LEFT(CONVERT(sql_text USING utf8mb4), 2000) AS sql_text, user_host
                  FROM mysql.slow_log ORDER BY start_time DESC LIMIT 100";
            $rows = pdo()->query($q)->fetchAll(PDO::FETCH_ASSOC);
        }
        return ['ok' => true, 'on' => (int) $v[0] === 1, 'long' => (float) $v[1], 'output' => $v[2],
                'noindex' => (int) $v[3] === 1, 'rows' => $rows];
    } catch (Throwable $e) {
        return ['ok' => false, 'error' => $e->getMessage()];
    }
}

/** Bật/tắt slow log (SET GLOBAL: mất khi MySQL khởi động lại). */
function slowSet(bool $on, float $long, bool $noindex): array
{
    if ($long < 0 || $long > 60) {
        return ['ok' => false, 'out' => 'ngưỡng phải trong 0–60 giây'];
    }
    try {
        $p = pdo();
        if ($on) {
            $p->exec("SET GLOBAL log_output = 'TABLE'");
            $p->exec('SET GLOBAL long_query_time = ' . number_format($long, 3, '.', ''));
            $p->exec('SET GLOBAL log_queries_not_using_indexes = ' . ($noindex ? 'ON' : 'OFF'));
        }
        $p->exec('SET GLOBAL slow_query_log = ' . ($on ? 'ON' : 'OFF'));
        return ['ok' => true, 'out' => $on ? 'Đã bật slow query log (kết nối mới mới áp dụng ngưỡng).' : 'Đã tắt slow query log.'];
    } catch (Throwable $e) {
        return ['ok' => false, 'out' => $e->getMessage()];
    }
}

function slowClear(): array
{
    try {
        $p = pdo();
        $was = (int) $p->query('SELECT @@slow_query_log')->fetchColumn();
        $p->exec('SET GLOBAL slow_query_log = OFF');
        $p->exec('TRUNCATE TABLE mysql.slow_log');
        if ($was) {
            $p->exec('SET GLOBAL slow_query_log = ON');
        }
        return ['ok' => true, 'out' => 'Đã xóa bảng mysql.slow_log'];
    } catch (Throwable $e) {
        return ['ok' => false, 'out' => $e->getMessage()];
    }
}
