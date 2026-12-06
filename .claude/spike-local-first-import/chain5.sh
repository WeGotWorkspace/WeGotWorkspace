#!/usr/bin/env bash
S=/private/tmp/claude-501/s/820412490578/scratchpad; F=$S/fixtures/corpus-18875.vcf
cd "$(dirname "$0")"
run() { node run-e2e.mjs "$@" > $S/log-$1-$RANDOM.log 2>&1; }
run reimport-fresh $F --out $S/result-reimport-fresh-device.json
node clean-cards.mjs admin; run reload-saving $F --out $S/result-reload-saving.json
echo done > $S/chain5.done
