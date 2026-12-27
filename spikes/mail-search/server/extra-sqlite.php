<?php
$db = new PDO('sqlite:'.$argv[1]); $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$n = (int) $db->query('SELECT COUNT(*) FROM mail_messages')->fetchColumn();
$db->exec("CREATE VIRTUAL TABLE temp.v USING fts5vocab('main', 'mail_fts', 'row')");
$top = $db->query('SELECT term, doc FROM temp.v WHERE length(term)>=4 ORDER BY doc DESC LIMIT 3')->fetchAll(PDO::FETCH_NUM);
$pre = ['ade','con','ste','pro','int','tra'];
$sets = ['1-verycommon' => array_map(fn($r)=>[$r[0]], $top), '1-prefix3' => array_map(fn($p)=>[$p], $pre)];
file_put_contents(__DIR__."/extra-terms-$n.json", json_encode(['top'=>$top,'sets'=>$sets]));
$order = ' ORDER BY m.received_at DESC, m.id DESC';
$v = [
 'like_with_body' => fn($t) => ["SELECT m.id, m.thread_id FROM mail_messages m JOIN mail_bodies b ON b.id=m.id WHERE m.account_id=1 AND (m.search_text LIKE ? OR b.body LIKE ?)$order", ["%$t[0]%","%$t[0]%"]],
 'fts5' => fn($t) => ["SELECT m.id, m.thread_id FROM mail_fts f JOIN mail_messages m ON m.id=f.rowid WHERE mail_fts MATCH ? AND m.account_id=1$order", ['"'.$t[0].'"*']],
 'fts5_limit200' => fn($t) => ["SELECT m.id, m.thread_id FROM mail_fts f JOIN mail_messages m ON m.id=f.rowid WHERE mail_fts MATCH ? AND m.account_id=1$order LIMIT 200", ['"'.$t[0].'"*']],
];
$cells=[];
foreach ($v as $name=>$b) foreach ($sets as $cell=>$list) { $ts=[];$h=[];
  foreach ($list as $t) { [$s,$p]=$b($t); $st=$db->prepare($s); $st->execute($p); $st->fetchAll();
    for($r=0;$r<5;$r++){ $a=hrtime(true); $st->execute($p); $rows=$st->fetchAll(PDO::FETCH_NUM); $ts[]=(hrtime(true)-$a)/1e6; } $h[]=count($rows);}
  sort($ts); $cells[]=['variant'=>$name,'cell'=>$cell,'median_ms'=>round($ts[(int)(count($ts)/2)],2),'p95_ms'=>round($ts[(int)round(0.95*(count($ts)-1))],2),'avg_hits'=>(int)(array_sum($h)/count($h))]; }
echo json_encode(['n'=>$n,'top'=>$top,'cells'=>$cells], JSON_PRETTY_PRINT),"\n";
