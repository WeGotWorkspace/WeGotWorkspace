#!/usr/bin/env bash
S=/private/tmp/claude-501/s/820412490578/scratchpad; F=$S/fixtures/corpus-18875.vcf
cd "$(dirname "$0")"
run() { node run-e2e.mjs "$@" > $S/log-$1-$RANDOM.log 2>&1; }
# re-imports against the server's full book of 18,854 cards
run reimport-fresh $F --out $S/result-reimport-fresh-device.json
run reimport-same $F --storage /private/tmp/claude-501/s/820412490578/scratchpad/profile-device2-166 --out $S/result-reimport-same-device.json
node clean-cards.mjs admin; run offline $F --storage $S/profile-device1c-$$
cp $S/result-offline.json $S/result-offline-18875.json
node clean-cards.mjs admin; run reload-saving $F --out $S/result-reload-saving.json
echo done > $S/chain4.done
