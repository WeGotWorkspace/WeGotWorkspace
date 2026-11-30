# Spike: version history store (Epic #2399)

Throwaway prototype, not wired into the API. Report: [`docs/spikes/version-history-store.md`](../../docs/spikes/version-history-store.md).

- `src/LineDiff.php` — linear-space Myers line diff (middle snake, divide and conquer), edit cap + time budget, exact applier.
- `src/DeltaCodec.php` — hunk list ⇄ deflated text blob.
- `src/VersionStore.php` — reverse deltas + keyframes + sha256 per version, coalescing rule, read / list. SQLite metadata, blob files.
- `bench/` — generators (`gen.php`), single diff case (`case.php`, `matrix.sh`, `libs.sh`), 500-version chains (`chain.php`, `chains.sh`), coalescing simulation (`coalesce.php`), fuzz (`fuzz.php`), corruption (`corrupt.php`), smoke test against a brute-force edit distance (`smoke.php`). Raw results in `bench/results/`.

Run from the repo root, plain PHP 8.4+ with pdo_sqlite and zlib, no Composer:

```bash
php spikes/version-history-store/bench/smoke.php
```

```bash
php spikes/version-history-store/bench/fuzz.php 2500 101 /tmp/vh-fuzz
```

```bash
php -d memory_limit=128M spikes/version-history-store/bench/case.php ours ycsv 50000 scattered 4000
```

The library comparison (`libs.sh`) needs `ergebnis/differ`, `php-forge/diff` and `yetanotherape/diff-match-patch` installed with Composer in a scratch folder; pass its `vendor` path.
