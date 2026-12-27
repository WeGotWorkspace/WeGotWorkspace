<?php
// Seeds a throwaway SQLite DB with N mail_messages rows shaped like MailMessageIndexer writes,
// plus a body table (first 64 KB, lowercase) and a contentless FTS5 index.
// Usage: php gen.php N out.db
declare(strict_types=1);
ini_set('memory_limit', '1024M');
$n = (int) $argv[1];
$out = $argv[2];
@unlink($out);
mt_srand(4012026);

// Vocabulary: dictionary words in a seeded shuffle, Zipf-ish weights (s = 1.05).
$words = array_values(array_unique(array_map('strtolower', file('/usr/share/dict/words', FILE_IGNORE_NEW_LINES))));
// Deterministic shuffle
for ($i = count($words) - 1; $i > 0; $i--) { $j = mt_rand(0, $i); [$words[$i], $words[$j]] = [$words[$j], $words[$i]]; }
$V = 60000;
$words = array_slice($words, 0, $V);
// Lookup table: 2M slots filled proportionally to 1/rank^s.
$table = [];
$H = 0.0; for ($r = 1; $r <= $V; $r++) { $H += 1 / ($r ** 1.05); }
$slots = 2_000_000; $acc = 0.0; $k = 0;
for ($r = 1; $r <= $V; $r++) {
    $acc += (1 / ($r ** 1.05)) / $H;
    $end = (int) round($acc * $slots);
    for (; $k < $end; $k++) { $table[] = $r - 1; }
}
while (count($table) < $slots) { $table[] = $V - 1; }
$T = count($table) - 1;
$w = function () use (&$words, &$table, $T): string { return $words[$table[mt_rand(0, $T)]]; };
$sentence = function (int $len) use ($w): string {
    $s = []; for ($i = 0; $i < $len; $i++) { $s[] = $w(); }
    return ucfirst(implode(' ', $s)).'.';
};
$text = function (int $bytes) use ($sentence): string {
    $out = ''; $p = '';
    while (strlen($out) < $bytes) {
        $p .= $sentence(mt_rand(6, 18)).' ';
        if (mt_rand(0, 4) === 0) { $out .= trim($p)."\n\n"; $p = ''; }
    }
    return substr($out.$p, 0, $bytes);
};
// Lognormal body size: median 2 KB, sigma 1.1, capped at 64 KB.
$bodySize = function (): int {
    $u1 = mt_rand(1, PHP_INT_MAX) / PHP_INT_MAX; $u2 = mt_rand(1, PHP_INT_MAX) / PHP_INT_MAX;
    $z = sqrt(-2 * log($u1)) * cos(2 * M_PI * $u2);
    return (int) max(80, min(65536, 2048 * exp(1.1 * $z)));
};
// Contacts
$domains = []; for ($i = 0; $i < 300; $i++) { $domains[] = $words[mt_rand(0, 20000)].'.'.['com', 'nl', 'org', 'io', 'de'][mt_rand(0, 4)]; }
$contacts = [];
for ($i = 0; $i < 3000; $i++) {
    $f = ucfirst($words[mt_rand(0, 30000)]); $l = ucfirst($words[mt_rand(0, 30000)]);
    $contacts[] = ['name' => "$f $l", 'email' => strtolower($f).'.'.strtolower($l).'@'.$domains[mt_rand(0, 299)]];
}
$me = ['name' => 'Sam Example', 'email' => 'sam@example.org'];

$db = new PDO('sqlite:'.$out);
$db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$db->exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=4096;');
$db->exec(<<<SQL
CREATE TABLE mail_messages (
  id integer primary key autoincrement, account_id integer not null, mailbox_id integer not null, uid integer not null,
  thread_id integer not null, message_id varchar(255), in_reply_to text, "references" text, subject text,
  from_json text, to_json text, cc_json text, bcc_json text, reply_to_json text, sent_at integer, received_at integer not null,
  size integer not null default 0, keywords text, modseq integer, has_attachment tinyint(1) not null default 0,
  preview varchar(1024), search_text text);
CREATE UNIQUE INDEX mm_mailbox_uid ON mail_messages(mailbox_id, uid);
CREATE INDEX mm_thread ON mail_messages(thread_id);
CREATE INDEX mm_account_received ON mail_messages(account_id, received_at);
CREATE INDEX mm_account_msgid ON mail_messages(account_id, message_id);
CREATE TABLE mail_bodies (id integer primary key, body text);
SQL);
$ins = $db->prepare('INSERT INTO mail_messages (account_id, mailbox_id, uid, thread_id, message_id, subject, from_json, to_json, cc_json, sent_at, received_at, size, keywords, modseq, has_attachment, preview, search_text) VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
$insB = $db->prepare('INSERT INTO mail_bodies (id, body) VALUES (?,?)');
$db->beginTransaction();
$thread = 0; $left = 0; $subject = '';
$t0 = 1_700_000_000; $uids = [1 => 0, 2 => 0, 3 => 0, 4 => 0, 5 => 0];
$threadsOut = fopen(dirname($out).'/threads-'.$n.'.jsonl', 'w');
$cur = null;
$flush = function () use (&$cur, $threadsOut) { if ($cur) { fwrite($threadsOut, json_encode($cur)."\n"); } $cur = null; };
for ($i = 1; $i <= $n; $i++) {
    if ($left === 0) {
        $flush();
        $thread++; $left = min(12, 1 + (int) floor(-log(mt_rand(1, 1000) / 1000) * 1.5));
        $subject = ucfirst(trim($sentence(mt_rand(3, 8)), '.'));
        $cur = ['id' => "t$thread", 'subject' => $subject, 'starred' => mt_rand(0, 20) === 0, 'tags' => [], 'messages' => []];
    }
    $left--;
    $from = mt_rand(0, 3) === 0 ? $me : $contacts[mt_rand(0, 2999)];
    $to = [mt_rand(0, 3) === 0 ? $contacts[mt_rand(0, 2999)] : $me];
    $cc = []; for ($c = mt_rand(0, 6) > 4 ? mt_rand(1, 4) : 0; $c > 0; $c--) { $cc[] = $contacts[mt_rand(0, 2999)]; }
    $body = $text($bodySize());
    $preview = mb_substr(preg_replace('/\s+/', ' ', $body), 0, 256);
    $subj = ($cur['messages'] ? 'Re: ' : '').$subject;
    $searchText = mb_strtolower(mb_substr(implode(' ', [$subj, ...array_map(static fn (array $a): string => ($a['name'] ?? '').' '.$a['email'], [$from, ...$to, ...$cc]), $preview]), 0, 4000));
    $mb = mt_rand(1, 5); $uids[$mb]++;
    $at = $t0 + $i * 300;
    $att = mt_rand(0, 9) === 0;
    $ins->execute([$mb, $uids[$mb], $thread, "<m$i@x>", $subj, json_encode([$from]), json_encode($to), json_encode($cc), $at, $at, strlen($body) + 2000, json_encode(mt_rand(0, 3) ? ['$seen' => true] : []), $i, $att ? 1 : 0, $preview, $searchText]);
    $insB->execute([$i, mb_strtolower($body)]);
    $cur['messages'][] = ['id' => "m$i", 'from' => $from, 'to' => $to, 'cc' => $cc, 'date' => gmdate('c', $at), 'body' => [$preview], 'attachments' => $att ? [['id' => "a$i", 'name' => $w().'.pdf', 'sizeBytes' => 1000, 'contentType' => 'application/pdf']] : [], 'unread' => mt_rand(0, 3) === 0];
    if ($i % 20000 === 0) { $db->commit(); $db->beginTransaction(); fwrite(STDERR, "$i\n"); }
}
$flush(); fclose($threadsOut);
$db->commit();
$base = (int) $db->query('PRAGMA page_count')->fetchColumn() * 4096;

$t = microtime(true);
$db->exec("CREATE VIRTUAL TABLE mail_fts USING fts5(subject, people, preview, body, content='', tokenize='unicode61 remove_diacritics 2')");
$db->exec("INSERT INTO mail_fts(rowid, subject, people, preview, body) SELECT m.id, m.subject, m.from_json || ' ' || m.to_json || ' ' || m.cc_json, m.preview, b.body FROM mail_messages m JOIN mail_bodies b ON b.id = m.id");
$db->exec("INSERT INTO mail_fts(mail_fts) VALUES('optimize')");
$ftsBuild = microtime(true) - $t;
$sizes = [];
foreach ($db->query("SELECT name, SUM(pgsize) s FROM dbstat GROUP BY name") as $r) { $sizes[$r['name']] = (int) $r['s']; }
$avgBody = (float) $db->query('SELECT AVG(length(body)) FROM mail_bodies')->fetchColumn();
$threads = $thread;
echo json_encode(compact('n', 'threads', 'base', 'ftsBuild', 'avgBody', 'sizes'), JSON_PRETTY_PRINT), "\n";
