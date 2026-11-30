#!/bin/sh
# 500-version chains: sh chains.sh <workdir> > results/chains.jsonl
cd "$(dirname "$0")"
for k in 25 50 100 0; do
  for spec in "md 50000" "md 500000" "ycsv 10000"; do
    php -d memory_limit=128M chain.php $spec 500 $k "$1"
  done
done
for spec in "md 2000000" "ycsv 50000"; do php -d memory_limit=128M chain.php $spec 500 50 "$1"; done
php -d memory_limit=128M chain.php ycsv 50000 500 0 "$1"
for k in 50 0; do for spec in "ycsv 50000" "md 2000000"; do php -d memory_limit=128M chain.php $spec 500 $k "$1" nosort; done; done
