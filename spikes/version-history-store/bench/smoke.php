<?php
require __DIR__ . '/../src/LineDiff.php';
require __DIR__ . '/../src/DeltaCodec.php';
use Spike\VersionHistory\{LineDiff, DeltaCodec};
// brute-force reference edit distance (insert/delete only) for small inputs
function ref(array $a, array $b): int { $n=count($a);$m=count($b);$p=range(0,$m);
 for($i=1;$i<=$n;$i++){$c=[$i];for($j=1;$j<=$m;$j++){$c[$j]=$a[$i-1]===$b[$j-1]?$p[$j-1]:1+min($p[$j],$c[$j-1]);}$p=$c;} return $p[$m]; }
mt_srand(1); $bad=0;
for($t=0;$t<20000;$t++){ $al=mt_rand(1,4); $a=[];$b=[]; $n=mt_rand(0,12);$m=mt_rand(0,12);
 for($i=0;$i<$n;$i++)$a[]=(string)mt_rand(0,$al); for($i=0;$i<$m;$i++)$b[]=(string)mt_rand(0,$al);
 $h=LineDiff::diff($a,$b,1000); $r=LineDiff::apply($a,$h);
 if($r!==$b || LineDiff::editCount($h)!==ref($a,$b)){ $bad++; if($bad<4){echo json_encode([$a,$b,$h,LineDiff::editCount($h),ref($a,$b)]),"\n";} }
 $s=implode("\n",$a); $s2=implode("\n",$b); if(DeltaCodec::apply($s, DeltaCodec::encode(LineDiff::diff(explode("\n",$s),explode("\n",$s2))))!==$s2) {$bad++; echo "codec\n";}
}
echo "bad=$bad\n";
