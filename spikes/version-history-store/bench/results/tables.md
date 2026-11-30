### Diff per edit pattern (our LineDiff, cap 4000, budget 2 s)

Time is the diff only; peak is the whole process (both versions in memory). Delta is the deflated reverse delta; full gz is one deflated full copy.

| File | Pattern | Diff time | Edits | Delta | Full gz | Peak (256M) | 128M |
|---|---|--:|--:|--:|--:|--:|---|
| Markdown 5 KB | few | 0.1 ms | 6 | 221 B | 1.4 KB | 1 MB | ok (1 MB) |
| Markdown 5 KB | scattered | 0.3 ms | 36 | 688 B | 1.4 KB | 1.1 MB | ok (1.1 MB) |
| Markdown 5 KB | insert | 0.3 ms | 23 | 108 B | 1.4 KB | 1.1 MB | ok (1.1 MB) |
| Markdown 5 KB | move | 0.1 ms | 30 | 334 B | 1.4 KB | 1 MB | ok (1 MB) |
| Markdown 5 KB | sort | 0.5 ms | 54 | 1.2 KB | 1.4 KB | 1.1 MB | ok (1.1 MB) |
| Markdown 5 KB | paste | 0.1 ms | 10 | 272 B | 1.4 KB | 1 MB | ok (1 MB) |
| Markdown 50 KB | few | 0.2 ms | 6 | 290 B | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | scattered | 0.6 ms | 40 | 727 B | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | insert | 0.6 ms | 25 | 389 B | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | move | 0.5 ms | 66 | 1.1 KB | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 50 KB | sort | 46.9 ms | 632 | 11 KB | 10.4 KB | 1.5 MB | ok (1.5 MB) |
| Markdown 50 KB | paste | 0.8 ms | 100 | 1.7 KB | 10.5 KB | 1.3 MB | ok (1.3 MB) |
| Markdown 500 KB | few | 2.8 ms | 6 | 270 B | 96.2 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | scattered | 3.5 ms | 40 | 431 B | 95.6 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | insert | 3 ms | 25 | 465 B | 95.8 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | move | 11.9 ms | 400 | 4.2 KB | 95.8 KB | 4.3 MB | ok (4.3 MB) |
| Markdown 500 KB | sort | 1058.7 ms | keyframe (over cap) | — | 95.9 KB | 3.5 MB | ok (3.5 MB) |
| Markdown 500 KB | paste | 63.3 ms | 1000 | 9.9 KB | 95.6 KB | 4.4 MB | ok (4.4 MB) |
| Markdown 2 MB | few | 10.9 ms | 6 | 199 B | 379.3 KB | 15.4 MB | ok (15.4 MB) |
| Markdown 2 MB | scattered | 14.3 ms | 40 | 826 B | 380 KB | 15.3 MB | ok (15.3 MB) |
| Markdown 2 MB | insert | 14.2 ms | 25 | 224 B | 379.7 KB | 15.4 MB | ok (15.4 MB) |
| Markdown 2 MB | move | 21.3 ms | 400 | 4.6 KB | 379.1 KB | 15.3 MB | ok (15.3 MB) |
| Markdown 2 MB | sort | 959.4 ms | keyframe (over cap) | — | 380.3 KB | 11.9 MB | ok (11.9 MB) |
| Markdown 2 MB | paste | 65.2 ms | 1000 | 10 KB | 380.7 KB | 15.4 MB | ok (15.4 MB) |
| .ycsv 1k rows (0.1 MB) | few | 0.4 ms | 6 | 175 B | 18.3 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | scattered | 2 ms | 96 | 1.4 KB | 18.3 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | insert | 0.7 ms | 25 | 345 B | 18.2 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | move | 10 ms | 378 | 3.9 KB | 18.1 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 1k rows (0.1 MB) | sort | 303.2 ms | 1672 | 15.7 KB | 18 KB | 1.8 MB | ok (1.8 MB) |
| .ycsv 1k rows (0.1 MB) | paste | 2.5 ms | 200 | 2.2 KB | 18.2 KB | 1.5 MB | ok (1.5 MB) |
| .ycsv 10k rows (0.9 MB) | few | 4.6 ms | 6 | 169 B | 171.9 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | scattered | 8.8 ms | 100 | 1.5 KB | 172.1 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | insert | 5.9 ms | 25 | 324 B | 172.4 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | move | 12.6 ms | 400 | 4.1 KB | 172.4 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 10k rows (0.9 MB) | sort | 892.6 ms | keyframe (over cap) | — | 171.9 KB | 6.2 MB | ok (6.2 MB) |
| .ycsv 10k rows (0.9 MB) | paste | 59.1 ms | 1000 | 9.4 KB | 172 KB | 7.4 MB | ok (7.4 MB) |
| .ycsv 50k rows (4.3 MB) | few | 16.8 ms | 6 | 195 B | 856.4 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | scattered | 33.4 ms | 100 | 1.5 KB | 857.1 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | insert | 27.8 ms | 25 | 385 B | 857.3 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | move | 26.3 ms | 400 | 4.1 KB | 857 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 50k rows (4.3 MB) | sort | 920 ms | keyframe (over cap) | — | 856 KB | 27 MB | ok (27 MB) |
| .ycsv 50k rows (4.3 MB) | paste | 69.6 ms | 1000 | 9.4 KB | 857.2 KB | 33.8 MB | ok (33.8 MB) |
| .ycsv 95k rows (8.2 MB) | few | 33.9 ms | 6 | 208 B | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | scattered | 66 ms | 100 | 1.6 KB | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | insert | 54.8 ms | 25 | 363 B | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | move | 40.7 ms | 400 | 4.1 KB | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 95k rows (8.2 MB) | sort | 822.3 ms | keyframe (over cap) | — | 1.6 MB | 51.3 MB | ok (51.3 MB) |
| .ycsv 95k rows (8.2 MB) | paste | 77.1 ms | 1000 | 9.5 KB | 1.6 MB | 63.9 MB | ok (63.9 MB) |
| .ycsv 200k rows (17.2 MB) | few | 107.3 ms | 6 | 211 B | 3.3 MB | 133.1 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | scattered | 144.8 ms | 100 | 1.6 KB | 3.3 MB | 133.1 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | insert | 119.3 ms | 25 | 385 B | 3.3 MB | 133 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | move | 100.6 ms | 400 | 4 KB | 3.3 MB | 133.1 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | sort | 878.4 ms | keyframe (over cap) | — | 3.3 MB | 105.9 MB | **OOM** |
| .ycsv 200k rows (17.2 MB) | paste | 155.4 ms | 1000 | 9.5 KB | 3.3 MB | 133.1 MB | **OOM** |

### Libraries (256M, 30 s limit)

| File | Pattern | ours | ergebnis/differ 1.1 | php-forge/diff 0.1 | diff-match-patch 1.1 |
|---|---|--:|--:|--:|--:|
| .ycsv 10k rows (0.9 MB) | few | 6 ms / 7.4 MB | 14 ms / 10.5 MB | 23.3 ms / 13.1 MB | 49.4 ms / 15.9 MB |
| .ycsv 10k rows (0.9 MB) | scattered | 9.1 ms / 7.4 MB | 14.9 ms / 10.6 MB | 18.7 ms / 13.1 MB | 60.3 ms / 17.1 MB |
| .ycsv 10k rows (0.9 MB) | move | 12.3 ms / 7.4 MB | 16.5 ms / 10.6 MB | 22.6 ms / 13.1 MB | 44.7 ms / 14 MB |
| .ycsv 10k rows (0.9 MB) | sort | keyframe after 977.7 ms | **TIMEOUT** | **TIMEOUT** | 25089.7 ms / 49.6 MB |
| .ycsv 50k rows (4.3 MB) | few | 37.2 ms / 33.8 MB | 44.4 ms / 48.1 MB | 120 ms / 58.8 MB | 246.7 ms / 56 MB |
| .ycsv 50k rows (4.3 MB) | scattered | 73.3 ms / 33.8 MB | 130.7 ms / 48.3 MB | 170.5 ms / 58.8 MB | 526.1 ms / 78.4 MB |
| .ycsv 50k rows (4.3 MB) | move | 53 ms / 33.8 MB | 76.5 ms / 48.1 MB | 187.9 ms / 58.9 MB | 264.7 ms / 70.1 MB |
| .ycsv 50k rows (4.3 MB) | sort | keyframe after 1227.7 ms | **TIMEOUT** | **TIMEOUT** | **OOM** |
| Markdown 500 KB | few | 3.5 ms / 4.3 MB | 17.4 ms / 5.9 MB | 25.6 ms / 7.1 MB | 41 ms / 10.7 MB |
| Markdown 500 KB | scattered | 3.2 ms / 4.3 MB | 5.9 ms / 5.9 MB | 10.7 ms / 7.1 MB | 32.7 ms / 9.3 MB |
| Markdown 500 KB | move | 11.9 ms / 4.3 MB | 15.2 ms / 6 MB | 15.7 ms / 7.1 MB | 24.7 ms / 8.5 MB |
| Markdown 500 KB | sort | keyframe after 973.3 ms | 3469.3 ms / 8.3 MB | 3006.5 ms / 8 MB | 25028.6 ms / 42.4 MB |

### 500-version chains (memory_limit 128M; edit mix 60% few, 20% scattered, 10% insert, 5% move, 3% paste, 2% sort)

| File (final size) | Mix | Keyframe every | Full rows | Stored total | 500 full gz copies | Ratio | Delta median / p95 | Write median / p95 / max | Read oldest | Read oldest, verify each step | Peak write / read |
|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| Markdown 48.8 KB (139.7 KB) | default | 25 | 21 | 789.6 KB | 10.3 MB | 13.4× | 233 B / 3 KB | 5.8 / 11 / 183.9 ms | 0.6 ms | 0.8 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | 25 | 22 | 2.8 MB | 52.6 MB | 19× | 224 B / 4.8 KB | 26 / 49.9 / 921.5 ms | 9.2 ms | 38.6 ms | 5.5 / 3.9 MB |
| .ycsv 10k rows (887.5 KB) | default | 25 | 23 | 4.7 MB | 90.2 MB | 19.3× | 208 B / 4.2 KB | 106 / 374.7 / 2484.4 ms | 100.5 ms | 241.8 ms | 9.8 / 7.2 MB |
| Markdown 48.8 KB (139.7 KB) | default | 50 | 11 | 586.2 KB | 10.3 MB | 18× | 233 B / 3 KB | 38.7 / 211.8 / 1153 ms | 3.8 ms | 7.7 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | 50 | 16 | 2.1 MB | 52.6 MB | 25.5× | 223 B / 3 KB | 140.7 / 833.5 / 2612.4 ms | 53.4 ms | 216.8 ms | 5.4 / 4 MB |
| .ycsv 10k rows (887.5 KB) | default | 50 | 13 | 2.9 MB | 90.2 MB | 31.3× | 208 B / 4.2 KB | 66 / 145.4 / 2292.2 ms | 57 ms | 271 ms | 9.8 / 7.2 MB |
| Markdown 48.8 KB (139.7 KB) | default | 100 | 6 | 485.3 KB | 10.3 MB | 21.8× | 233 B / 3 KB | 17 / 35 / 487 ms | 6 ms | 3 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | 100 | 8 | 1.3 MB | 52.6 MB | 41× | 223 B / 4.7 KB | 78.4 / 172.8 / 2279 ms | 115.9 ms | 437.6 ms | 5.4 / 4 MB |
| .ycsv 10k rows (887.5 KB) | default | 100 | 8 | 2 MB | 90.2 MB | 45.4× | 208 B / 4.2 KB | 79.5 / 181.9 / 2203.4 ms | 87.9 ms | 353.4 ms | 9.8 / 7.2 MB |
| Markdown 48.8 KB (139.7 KB) | default | none | 2 | 405 KB | 10.3 MB | 26.1× | 234 B / 3 KB | 17.1 / 35.1 / 468.5 ms | 5.8 ms | 2.7 ms | 2.2 / 1.5 MB |
| Markdown 488.3 KB (628.3 KB) | default | none | 3 | 813.6 KB | 52.6 MB | 66.2× | 223 B / 4.8 KB | 39.9 / 152.9 / 2291.6 ms | 29.1 ms | 161.4 ms | 5.5 / 4 MB |
| .ycsv 10k rows (887.5 KB) | default | none | 4 | 1.3 MB | 90.2 MB | 71.1× | 208 B / 4.2 KB | 40.3 / 98.5 / 2063.5 ms | 55.8 ms | 180 ms | 9.8 / 7.2 MB |
| Markdown 1.9 MB (2.2 MB) | default | 50 | 13 | 5.4 MB | 188.3 MB | 35.1× | 257 B / 4.5 KB | 140.2 / 270.3 / 1752.1 ms | 38.8 ms | 262.5 ms | 17.9 / 11.9 MB |
| .ycsv 50k rows (4.2 MB) | default | 50 | 12 | 10.8 MB | 424.5 MB | 39.3× | 208 B / 9.1 KB | 146.2 / 370.7 / 1709.8 ms | 79.1 ms | 635.8 ms | 44.1 / 32.7 MB |
| .ycsv 50k rows (4.2 MB) | default | none | 4 | 4 MB | 424.5 MB | 106.3× | 208 B / 4.3 KB | 151.6 / 341.1 / 2138.9 ms | 181.6 ms | 1773.2 ms | 44.1 / 32.7 MB |
| .ycsv 50k rows (4.2 MB) | no sort/paste | 50 | 10 | 8.8 MB | 425.5 MB | 48.2× | 209 B / 4.1 KB | 166.7 / 275.6 / 658 ms | 82.2 ms | 643.9 ms | 44.1 / 32.5 MB |
| Markdown 1.9 MB (2.1 MB) | no sort/paste | 50 | 10 | 4.2 MB | 196.4 MB | 47.2× | 243 B / 1 KB | 80.7 / 98.1 / 134.1 ms | 40.5 ms | 321.3 ms | 16.3 / 11.6 MB |
| .ycsv 50k rows (4.2 MB) | no sort/paste | none | 1 | 1.2 MB | 425.5 MB | 356.1× | 209 B / 4.1 KB | 118.9 / 288.9 / 744.9 ms | 604.9 ms | 7187.5 ms | 44.1 / 32.9 MB |
| Markdown 1.9 MB (2.1 MB) | no sort/paste | none | 1 | 654.1 KB | 196.4 MB | 307.4× | 243 B / 1 KB | 80.6 / 109.6 / 185.9 ms | 306.7 ms | 3034 ms | 16.3 / 12.2 MB |
