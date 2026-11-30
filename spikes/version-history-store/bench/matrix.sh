#!/bin/sh
# Usage: sh matrix.sh <vendor-dir-with-libs> > results/matrix.jsonl
cd "$(dirname "$0")"
V="$1"
for mem in 128M 256M; do
  for spec in "md 5000" "md 50000" "md 500000" "md 2000000" "ycsv 1000" "ycsv 10000" "ycsv 50000" "ycsv 200000"; do
    for p in few scattered insert move sort paste; do
      php -d memory_limit=$mem case.php ours $spec $p 4000 | sed "s/^{/{\"mem\":\"$mem\",/"
    done
  done
done
[ -n "$V" ] || exit 0
for spec in "md 500000" "ycsv 10000" "ycsv 50000" "ycsv 200000"; do
  for p in scattered move sort; do
    for e in ergebnis phpforge dmp; do
      php -d memory_limit=256M case.php $e $spec $p 0 "$V" 2>/dev/null | sed "s/^{/{\"mem\":\"256M\",/"
    done
  done
done
