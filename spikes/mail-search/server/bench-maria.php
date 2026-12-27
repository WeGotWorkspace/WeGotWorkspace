<?php
// Loads a seeded SQLite DB into MariaDB and times LIKE (current), LIKE incl. body, FULLTEXT boolean.
// Usage: php bench-maria.php mail-10k.db schema
declare(strict_types=1);
ini_set('memory_limit', '2048M');
[$_, $file, $schema] = $argv;
$src = new PDO("sqlite:".$file); $src->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_NUM);
$my = new PDO('mysql:host=127.0.0.1;port=33999', 'root', 'spike', [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, Pdo\Mysql::ATTR_USE_BUFFERED_QUERY => true]);
$my->exec("DROP DATABASE IF EXISTS $schema; CREATE DATABASE $schema; USE $schema");
$my->exec(<<<SQL
CREATE TABLE mail_messages (
  id bigint unsigned primary key auto_increment, account_id bigint unsigned not null, mailbox_id bigint unsigned not null, uid bigint unsigned not null,
  thread_id bigint unsigned not null, message_id varchar(255), subject text, from_json text, to_json text, cc_json text,
  received_at bigint unsigned not null, has_attachment tinyint(1) not null default 0, preview varchar(1024), search_text text,
  UNIQUE KEY (mailbox_id, uid), KEY (thread_id), KEY (account_id, received_at)) ENGINE=InnoDB;
CREATE TABLE mail_bodies (id bigint unsigned primary key, body mediumtext) ENGINE=InnoDB;
SQL);
$t = microtime(true);
$rows = $src->query('SELECT m.id, m.mailbox_id, m.uid, m.thread_id, m.message_id, m.subject, m.from_json, m.to_json, m.cc_json, m.received_at, m.has_attachment, m.preview, m.search_text, b.body FROM mail_messages m JOIN mail_bodies b ON b.id = m.id ORDER BY m.id');
$batch = [];
$flush = function () use (&$batch, $my) {
    if (! $batch) return;
    $ph = implode(',', array_fill(0, count($batch), '(?,1,?,?,?,?,?,?,?,?,?,?,?,?)'));
    $p = []; $pb = [];
    foreach ($batch as $r) { array_push($p, $r[0], $r[1], $r[2], $r[3], $r[4], $r[5], $r[6], $r[7], $r[8], $r[9], $r[10], $r[11], $r[12]); array_push($pb, $r[0], $r[13]); }
    $my->prepare("INSERT INTO mail_messages (id, account_id, mailbox_id, uid, thread_id, message_id, subject, from_json, to_json, cc_json, received_at, has_attachment, preview, search_text) VALUES $ph")->execute($p);
    $my->prepare('INSERT INTO mail_bodies (id, body) VALUES '.implode(',', array_fill(0, count($batch), '(?,?)')))->execute($pb);
    $batch = [];
};
$my->beginTransaction();
foreach ($rows as $r) { $batch[] = $r; if (count($batch) >= 200) { $flush(); } }
$flush();
$my->commit();
$load = microtime(true) - $t;
// FULLTEXT on the same text the FTS5 table holds: subject + people + preview (search_text) and body.
$t = microtime(true);
$my->exec('CREATE TABLE mail_search (id bigint unsigned primary key, search_text text, body mediumtext, FULLTEXT KEY ft (search_text, body)) ENGINE=InnoDB');
$ftCreate = microtime(true);
$my->exec('ALTER TABLE mail_search DROP INDEX ft');
$my->exec('INSERT INTO mail_search (id, search_text, body) SELECT m.id, m.search_text, b.body FROM mail_messages m JOIN mail_bodies b ON b.id = m.id');
$copy = microtime(true) - $ftCreate;
$t = microtime(true);
$my->exec('ALTER TABLE mail_search ADD FULLTEXT KEY ft (search_text, body)');
$ftBuild = microtime(true) - $t;
$my->query('ANALYZE TABLE mail_messages, mail_bodies, mail_search')->fetchAll();

$n = (int) $my->query('SELECT COUNT(*) FROM mail_messages')->fetchColumn();
$sets = json_decode(file_get_contents(__DIR__."/terms-$n.json"), true);
$extra = json_decode(file_get_contents(__DIR__."/extra-terms-$n.json"), true)['sets'];
$sets += $extra;
$order = ' ORDER BY m.received_at DESC, m.id DESC';
$like = fn ($t) => '%'.$t.'%';
$variants = [
    'like_current' => fn ($terms) => ["SELECT m.id, m.thread_id FROM mail_messages m WHERE m.account_id = 1 AND ".implode(' AND ', array_fill(0, count($terms), "m.search_text LIKE ? ESCAPE '!'")).$order, array_map($like, $terms)],
    'like_with_body' => function ($terms) use ($like, $order) {
        $p = []; foreach ($terms as $t) { $p[] = $like($t); $p[] = $like($t); }
        return ["SELECT m.id, m.thread_id FROM mail_messages m JOIN mail_bodies b ON b.id = m.id WHERE m.account_id = 1 AND ".implode(' AND ', array_fill(0, count($terms), "(m.search_text LIKE ? ESCAPE '!' OR b.body LIKE ? ESCAPE '!')")).$order, $p];
    },
    'fulltext' => fn ($terms) => ["SELECT m.id, m.thread_id FROM mail_search s JOIN mail_messages m ON m.id = s.id WHERE MATCH(s.search_text, s.body) AGAINST (? IN BOOLEAN MODE) AND m.account_id = 1".$order, [implode(' ', array_map(fn ($t) => '+'.$t.'*', $terms))]],
];
$pct = function (array $xs, float $p): float { sort($xs); return $xs[(int) min(count($xs) - 1, floor($p * (count($xs) - 1) + 0.5))]; };
$cells = [];
foreach ($variants as $name => $b) {
    foreach ($sets as $cell => $list) {
        if ($name === 'like_current' && str_starts_with($cell, '1-') && in_array($cell, ['1-verycommon', '1-prefix3'], true)) continue;
        $ts = []; $h = [];
        foreach ($list as $terms) {
            [$sql, $p] = $b($terms);
            $st = $my->prepare($sql); $st->execute($p); $st->fetchAll();
            for ($r = 0; $r < 5; $r++) { $a = hrtime(true); $st->execute($p); $res = $st->fetchAll(PDO::FETCH_NUM); $ts[] = (hrtime(true) - $a) / 1e6; }
            $h[] = count($res);
        }
        $cells[] = ['variant' => $name, 'cell' => $cell, 'median_ms' => round($pct($ts, 0.5), 2), 'p95_ms' => round($pct($ts, 0.95), 2), 'avg_hits' => (int) round(array_sum($h) / count($h))];
        fwrite(STDERR, "$name $cell ".round($pct($ts, 0.5), 1)."ms\n");
    }
}
$sizes = $my->query("SELECT name, file_size FROM information_schema.INNODB_SYS_TABLESPACES WHERE name LIKE '$schema/%'")->fetchAll(PDO::FETCH_KEY_PAIR);
echo json_encode(['n' => $n, 'engine' => 'mariadb '.$my->query('select version()')->fetchColumn(), 'load_s' => round($load, 1), 'copy_s' => round($copy, 1), 'ft_build_s' => round($ftBuild, 1), 'sizes' => $sizes, 'cells' => $cells], JSON_PRETTY_PRINT), "\n";
