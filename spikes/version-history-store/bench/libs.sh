#!/bin/sh
# Library comparison: sh libs.sh <vendor-dir> > results/libs.jsonl
cd "$(dirname "$0")"
for spec in "ycsv 10000" "ycsv 50000" "md 500000"; do
  for p in few scattered move sort; do
    for e in ours ergebnis phpforge dmp; do
      php -d memory_limit=256M case.php $e $spec $p 4000 "$1" 2>/dev/null | sed 's/^{/{"mem":"256M",/'
    done
  done
done
for mem in 128M 256M; do for p in few scattered insert move sort paste; do
  php -d memory_limit=$mem case.php ours ycsv 95000 $p 4000 2>/dev/null | sed "s/^{/{\"mem\":\"$mem\",/"
done; done
