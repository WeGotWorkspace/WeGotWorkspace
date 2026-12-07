<?php
require $argv[1].'/vendor/autoload.php';
$text = file_get_contents($argv[2]);
$n=0;$bad=0;$warn=0;$sizes=[];
foreach (preg_split('/(?=BEGIN:VCARD)/', $text, -1, PREG_SPLIT_NO_EMPTY) as $blk) {
  $n++; $sizes[]=strlen($blk);
  try { $c = Sabre\VObject\Reader::read($blk); $r=$c->validate(); if ($r) {$warn++; if($warn<4) echo json_encode(array_map(fn($x)=>$x['message'],$r)),"\n";} }
  catch (Throwable $e) { $bad++; if($bad<4) echo $e->getMessage(),"\n"; }
}
sort($sizes);
echo "cards=$n parseErrors=$bad withWarnings=$warn maxBytes=".end($sizes)." over512KiB=".count(array_filter($sizes,fn($s)=>$s>524288))."\n";
