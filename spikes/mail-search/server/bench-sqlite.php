<?php
// Times Email/query's text condition on SQLite: current LIKE (search_text), LIKE incl. body, FTS5.
// Usage: php bench-sqlite.php mail-10k.db  → writes terms-<n>.json and prints JSON results.
declare(strict_types=1);
ini_set('memory_limit', '2048M');
$file = $argv[1];
$db = new PDO('sqlite:'.$file);
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$n = (int) $db->query('SELECT COUNT(*) FROM mail_messages')->fetchColumn();
mt_srand(7);

$termsFile = __DIR__."/terms-$n.json";
if (! file_exists($termsFile)) {
    $db->exec("CREATE VIRTUAL TABLE temp.v USING fts5vocab('main', 'mail_fts', 'row')");
    $df = [];
    foreach ($db->query('SELECT term, doc FROM temp.v WHERE length(term) >= 4') as $r) { $df[$r['term']] = (int) $r['doc']; }
    $isRare = fn (string $t) => isset($df[$t]) && $df[$t] >= max(3, $n * 0.0005) && $df[$t] <= $n * 0.002;
    $isCommon = fn (string $t) => isset($df[$t]) && $df[$t] >= $n * 0.08 && $df[$t] <= $n * 0.35;
    $sets = [];
    foreach ([1, 2, 3] as $k) {
        foreach (['rare', 'common'] as $kind) {
            $got = [];
            while (count($got) < 6) {
                $id = mt_rand(1, $n);
                $body = (string) $db->query("SELECT body FROM mail_bodies WHERE id = $id")->fetchColumn();
                $toks = array_values(array_unique(preg_split('/[^a-z]+/', $body, -1, PREG_SPLIT_NO_EMPTY)));
                $rare = array_values(array_filter($toks, $isRare));
                $common = array_values(array_filter($toks, $isCommon));
                shuffle($rare); shuffle($common);
                if ($kind === 'rare') {
                    if (count($rare) < 1 || count($common) < $k - 1) continue;
                    $got[] = [$rare[0], ...array_slice($common, 0, $k - 1)];
                } else {
                    if (count($common) < $k) continue;
                    $got[] = array_slice($common, 0, $k);
                }
            }
            $sets["$k-$kind"] = $got;
        }
    }
    file_put_contents($termsFile, json_encode($sets, JSON_PRETTY_PRINT));
}
$sets = json_decode(file_get_contents($termsFile), true);

$like = fn (string $t) => '%'.$t.'%';
$order = ' ORDER BY m.received_at DESC, m.id DESC';
$variants = [
    'like_current' => function (array $terms) use ($like, $order) {
        $w = implode(' AND ', array_fill(0, count($terms), "m.search_text LIKE ? ESCAPE '!'"));
        return ["SELECT m.id, m.thread_id FROM mail_messages m WHERE m.account_id = 1 AND $w$order", array_map($like, $terms)];
    },
    'like_with_body' => function (array $terms) use ($like, $order) {
        $w = implode(' AND ', array_fill(0, count($terms), "(m.search_text LIKE ? ESCAPE '!' OR b.body LIKE ? ESCAPE '!')"));
        $p = []; foreach ($terms as $t) { $p[] = $like($t); $p[] = $like($t); }
        return ["SELECT m.id, m.thread_id FROM mail_messages m JOIN mail_bodies b ON b.id = m.id WHERE m.account_id = 1 AND $w$order", $p];
    },
    'fts5' => function (array $terms) use ($order) {
        $q = implode(' ', array_map(fn ($t) => '"'.$t.'"*', $terms));
        return ["SELECT m.id, m.thread_id FROM mail_fts f JOIN mail_messages m ON m.id = f.rowid WHERE mail_fts MATCH ? AND m.account_id = 1$order", [$q]];
    },
];
$pct = function (array $xs, float $p): float { sort($xs); return $xs[(int) min(count($xs) - 1, floor($p * (count($xs) - 1) + 0.5))]; };
$out = ['n' => $n, 'engine' => 'sqlite '.$db->query('select sqlite_version()')->fetchColumn(), 'cells' => []];
foreach ($variants as $name => $build) {
    foreach ($sets as $cell => $list) {
        $times = []; $hits = [];
        foreach ($list as $terms) {
            [$sql, $params] = $build($terms);
            $st = $db->prepare($sql);
            $st->execute($params); $st->fetchAll(); // warm-up
            for ($r = 0; $r < 5; $r++) {
                $t = hrtime(true);
                $st->execute($params);
                $rows = $st->fetchAll(PDO::FETCH_NUM);
                $times[] = (hrtime(true) - $t) / 1e6;
            }
            $hits[] = count($rows);
        }
        $out['cells'][] = ['variant' => $name, 'cell' => $cell, 'median_ms' => round($pct($times, 0.5), 2), 'p95_ms' => round($pct($times, 0.95), 2), 'avg_hits' => (int) round(array_sum($hits) / count($hits))];
        fwrite(STDERR, "$name $cell ".round($pct($times, 0.5), 1)."ms\n");
    }
}
echo json_encode($out, JSON_PRETTY_PRINT), "\n";
