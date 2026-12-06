<?php
declare(strict_types=1);

/* Dev Portal: lưu lịch sử số liệu bằng SQLite (~/.devportal/metrics.sqlite).
 *  - sample: mẫu thô mỗi phút, giữ cfg('keep_raw_hours') giờ.
 *  - rollup: gộp 5 phút (trung bình, lớn nhất), giữ cfg('keep_rollup_days') ngày.
 *  - kv:     trạng thái nhỏ của collector (bộ đếm CPU, MySQL, đường dẫn VHDX…).
 */
if (!defined('DEVPORTAL')) { http_response_code(404); exit; }

const STORE_ROLLUP_STEP = 300;
/* khoảng xem => [độ dài (giây), bước (giây), nguồn] */
const STORE_RANGES = [
    '1h'  => [3600, 60, 'sample'],
    '6h'  => [21600, 60, 'sample'],
    '24h' => [86400, 300, 'rollup'],
    '7d'  => [604800, 900, 'rollup'],
    '30d' => [2592000, 3600, 'rollup'],
];
const RE_METRIC = '/^[a-z0-9_@-]+(?:\.[a-z0-9_@-]+)*(?:\.\*)?$/i';

function storePath(): string
{
    global $HOME;
    return "$HOME/.devportal/metrics.sqlite";
}

function store(): PDO
{
    static $db = null;
    if ($db instanceof PDO) {
        return $db;
    }
    $dir = dirname(storePath());
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    $db = new PDO('sqlite:' . storePath(), null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_TIMEOUT => 5,
    ]);
    $db->exec('PRAGMA journal_mode = WAL');
    $db->exec('PRAGMA synchronous = NORMAL');
    $db->exec('PRAGMA busy_timeout = 5000');
    $db->exec('CREATE TABLE IF NOT EXISTS metric (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)');
    $db->exec('CREATE TABLE IF NOT EXISTS sample (mid INTEGER NOT NULL, ts INTEGER NOT NULL, v REAL, PRIMARY KEY (mid, ts)) WITHOUT ROWID');
    $db->exec('CREATE TABLE IF NOT EXISTS rollup (mid INTEGER NOT NULL, ts INTEGER NOT NULL, avg REAL, max REAL, PRIMARY KEY (mid, ts)) WITHOUT ROWID');
    $db->exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
    @chmod(storePath(), 0600);
    return $db;
}

function kvGet(string $k, mixed $default = null): mixed
{
    $st = store()->prepare('SELECT v FROM kv WHERE k = ?');
    $st->execute([$k]);
    $v = $st->fetchColumn();
    return $v === false ? $default : json_decode((string) $v, true);
}

function kvSet(string $k, mixed $v): void
{
    store()->prepare('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)')->execute([$k, json_encode($v)]);
}

/** @return array<string,int> tên => id (tự tạo id cho tên mới) */
function metricIds(array $names): array
{
    $db = store();
    $ins = $db->prepare('INSERT OR IGNORE INTO metric (name) VALUES (?)');
    $sel = $db->prepare('SELECT id FROM metric WHERE name = ?');
    $ids = [];
    foreach ($names as $n) {
        $ins->execute([$n]);
        $sel->execute([$n]);
        $ids[$n] = (int) $sel->fetchColumn();
    }
    return $ids;
}

/** Ghi một lượt mẫu (tên => giá trị) tại thời điểm $ts, cập nhật rollup, dọn dữ liệu cũ. */
function storeWrite(int $ts, array $values): void
{
    $db = store();
    $db->beginTransaction();
    try {
        $ids = metricIds(array_keys($values));
        $st = $db->prepare('INSERT OR REPLACE INTO sample (mid, ts, v) VALUES (?, ?, ?)');
        foreach ($values as $n => $v) {
            $st->execute([$ids[$n], $ts, $v === null ? null : (float) $v]);
        }
        // Gộp lại 2 ô 5 phút gần nhất (ô hiện tại có thể chưa đủ mẫu, sẽ được gộp lại ở lần sau)
        $from = intdiv($ts, STORE_ROLLUP_STEP) * STORE_ROLLUP_STEP - STORE_ROLLUP_STEP;
        $db->prepare('INSERT OR REPLACE INTO rollup (mid, ts, avg, max)
                      SELECT mid, (ts / ' . STORE_ROLLUP_STEP . ') * ' . STORE_ROLLUP_STEP . ', AVG(v), MAX(v)
                      FROM sample WHERE ts >= ? GROUP BY mid, ts / ' . STORE_ROLLUP_STEP)->execute([$from]);
        if (intdiv($ts, 60) % 10 === 0) {
            $db->prepare('DELETE FROM sample WHERE ts < ?')->execute([$ts - cfg('keep_raw_hours') * 3600]);
            $db->prepare('DELETE FROM rollup WHERE ts < ?')->execute([$ts - cfg('keep_rollup_days') * 86400]);
        }
        $db->commit();
    } catch (Throwable $e) {
        $db->rollBack();
        throw $e;
    }
}

/** Mở rộng 'svc.mem.*' thành danh sách tên có thật. */
function expandMetrics(array $patterns): array
{
    $names = [];
    $like = store()->prepare("SELECT name FROM metric WHERE name LIKE ? ESCAPE '\\' ORDER BY name");
    foreach ($patterns as $p) {
        if (str_ends_with($p, '.*')) {
            $like->execute([addcslashes(substr($p, 0, -1), '%_\\') . '%']);
            foreach ($like->fetchAll(PDO::FETCH_COLUMN) as $n) {
                $names[$n] = true;
            }
        } else {
            $names[$p] = true;
        }
    }
    return array_keys($names);
}

/**
 * Chuỗi thời gian đã căn theo lưới đều (thiếu mẫu = null, để biểu đồ hiện khoảng trống).
 * @return array{ok:bool, range?:string, step?:int, ts?:int[], series?:array<string,array<int,?float>>, error?:string}
 */
function storeHistory(array $patterns, string $range, ?int $now = null): array
{
    if (!isset(STORE_RANGES[$range])) {
        return ['ok' => false, 'error' => 'khoảng thời gian không hợp lệ'];
    }
    $patterns = array_values(array_filter(array_map('trim', $patterns), static fn ($p) => $p !== ''));
    if ($patterns === [] || count($patterns) > 30) {
        return ['ok' => false, 'error' => 'cần 1–30 số liệu'];
    }
    foreach ($patterns as $p) {
        if (!preg_match(RE_METRIC, $p)) {
            return ['ok' => false, 'error' => 'tên số liệu không hợp lệ: ' . $p];
        }
    }
    [$span, $step, $src] = STORE_RANGES[$range];
    $now ??= time();
    $end = intdiv($now, $step) * $step;
    $start = $end - $span + $step;
    $n = intdiv($end - $start, $step) + 1;
    $ts = [];
    for ($i = 0; $i < $n; $i++) {
        $ts[] = $start + $i * $step;
    }

    $series = [];
    try {
        $names = expandMetrics($patterns);
        $col = $src === 'sample' ? 'v' : 'avg';
        $st = store()->prepare("SELECT ($src.ts / $step) * $step AS b, AVG($col) AS v
                                FROM $src JOIN metric m ON m.id = $src.mid
                                WHERE m.name = ? AND $src.ts >= ? AND $src.ts <= ?
                                GROUP BY b ORDER BY b");
        foreach ($names as $name) {
            $vals = array_fill(0, $n, null);
            $st->execute([$name, $start, $end + $step - 1]);
            foreach ($st->fetchAll(PDO::FETCH_NUM) as [$b, $v]) {
                $i = intdiv((int) $b - $start, $step);
                if ($i >= 0 && $i < $n && $v !== null) {
                    $vals[$i] = round((float) $v, 3);
                }
            }
            $series[$name] = $vals;
        }
    } catch (Throwable $e) {
        return ['ok' => false, 'error' => 'không đọc được ' . storePath() . ': ' . $e->getMessage()];
    }
    return ['ok' => true, 'range' => $range, 'step' => $step, 'ts' => $ts, 'series' => $series];
}

/** Giá trị mới nhất (không cũ hơn $maxAge giây) của các số liệu. @return array<string,?float> */
function storeLatest(array $names, int $maxAge = 180): array
{
    $r = array_fill_keys($names, null);
    if (!is_file(storePath())) {
        return $r;
    }
    try {
        $st = store()->prepare('SELECT s.v FROM sample s JOIN metric m ON m.id = s.mid
                                WHERE m.name = ? AND s.ts >= ? ORDER BY s.ts DESC LIMIT 1');
        foreach ($names as $n) {
            $st->execute([$n, time() - $maxAge]);
            $v = $st->fetchColumn();
            $r[$n] = ($v === false || $v === null) ? null : (float) $v;
        }
    } catch (Throwable $e) {
        // chưa có dữ liệu: trả null
    }
    return $r;
}

/** Tổng giá trị của các số liệu (hỗ trợ 'x.*') từ thời điểm $since. @return array<string,float> */
function storeSums(array $patterns, int $since): array
{
    if (!is_file(storePath())) {
        return [];
    }
    $r = [];
    try {
        $st = store()->prepare('SELECT SUM(s.v) FROM sample s JOIN metric m ON m.id = s.mid WHERE m.name = ? AND s.ts >= ?');
        foreach (expandMetrics($patterns) as $n) {
            $st->execute([$n, $since]);
            $r[$n] = (float) $st->fetchColumn();
        }
    } catch (Throwable $e) {
        // chưa có dữ liệu
    }
    return $r;
}

/** Thời điểm collector ghi gần nhất (null nếu chưa chạy). */
function storeLastTs(): ?int
{
    if (!is_file(storePath())) {
        return null;
    }
    try {
        $v = store()->query('SELECT MAX(ts) FROM sample')->fetchColumn();
        return $v === null || $v === false ? null : (int) $v;
    } catch (Throwable $e) {
        return null;
    }
}

/** Thống kê file SQLite cho trang Cài đặt. */
function storeStats(): array
{
    $f = storePath();
    $size = 0;
    foreach ([$f, "$f-wal", "$f-shm"] as $p) {
        $size += is_file($p) ? (int) filesize($p) : 0;
    }
    $r = ['path' => $f, 'bytes' => $size, 'samples' => 0, 'rollups' => 0, 'metrics' => 0, 'oldest' => null, 'alerts' => 0];
    if (!is_file($f)) {
        return $r;
    }
    try {
        $db = store();
        $r['samples'] = (int) $db->query('SELECT COUNT(*) FROM sample')->fetchColumn();
        $r['rollups'] = (int) $db->query('SELECT COUNT(*) FROM rollup')->fetchColumn();
        $r['metrics'] = (int) $db->query('SELECT COUNT(*) FROM metric')->fetchColumn();
        $o = $db->query('SELECT MIN(ts) FROM rollup')->fetchColumn();
        $r['oldest'] = $o === null || $o === false ? null : (int) $o;
        $r['alerts'] = (int) $db->query("SELECT COUNT(*) FROM sqlite_master WHERE name = 'alert'")->fetchColumn()
            ? (int) $db->query('SELECT COUNT(*) FROM alert')->fetchColumn() : 0;
    } catch (Throwable $e) {
        $r['error'] = $e->getMessage();
    }
    return $r;
}

/** Xóa số liệu không còn được ghi (vd. site đã xóa) rồi nén file. */
function storeCompact(): array
{
    $before = storeStats()['bytes'];
    $db = store();
    $cut = time() - cfg('keep_rollup_days') * 86400;
    $db->prepare('DELETE FROM sample WHERE ts < ?')->execute([time() - cfg('keep_raw_hours') * 3600]);
    $db->prepare('DELETE FROM rollup WHERE ts < ?')->execute([$cut]);
    $gone = $db->exec('DELETE FROM metric WHERE id NOT IN (SELECT mid FROM sample) AND id NOT IN (SELECT mid FROM rollup)');
    $db->exec('PRAGMA wal_checkpoint(TRUNCATE)');
    $db->exec('VACUUM');
    return ['before' => $before, 'after' => storeStats()['bytes'], 'metrics_removed' => (int) $gone];
}
