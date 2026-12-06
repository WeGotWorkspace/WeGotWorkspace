#!/usr/bin/env bash
# Runs the remaining spike scenarios one after another against the own stack (one suite at a time).
S=/private/tmp/claude-501/s/820412490578/scratchpad; F=$S/fixtures/corpus-18875.vcf
cd "$(dirname "$0")"
run() { node run-e2e.mjs "$@" > $S/log-$1-$RANDOM.log 2>&1; }
node clean-cards.mjs admin; run offline $F --storage $S/profile-device1-$$
cp $S/result-offline.json $S/result-offline-18875.json
node clean-cards.mjs admin; run reload $F
node clean-cards.mjs admin; run twotab $F
node clean-cards.mjs admin; run reload-saving $F --out $S/result-reload-saving.json
# re-import: same device (local UID dedup), then a fresh device (server dedup)
node clean-cards.mjs admin; run online $F --storage $S/profile-device2-$$ --out $S/result-first-import-device2.json
run reimport-same $F --storage $S/profile-device2-$$ --out $S/result-reimport-same-device.json
run reimport-fresh $F --out $S/result-reimport-fresh-device.json
echo chain-done > $S/chain.done
