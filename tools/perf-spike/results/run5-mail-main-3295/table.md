| Idle API requests per minute | v0.1.139: mean (runs) | main: mean (runs) |
|---|---:|---:|
| **Total** | 112 (177 / 79 / 79) | 41 (41 / 41 / 41) |
| `POST /jmap Email/changes` | 26 (37 / 20 / 20) | 5 (5 / 5 / 5) |
| `POST /jmap Mailbox/get` | 26 (37 / 20 / 20) | 8 (8 / 8 / 8) |
| `POST /jmap Email/query+Email/get+Email/query` | 26 (37 / 20 / 20) | 5 (5 / 5 / 5) |
| `GET /jmap/events/{types}/{closeafter}/{ping}` | 19 (19 / 19 / 19) | 19 (19 / 19 / 19) |
| `POST /jmap Email/get` | 10 (30 / 0 / 0) | 1 (1 / 1 / 1) |
| `GET /jmap/session` | 6 (17 / 0 / 0) | 0 (0 / 0 / 0) |
| `POST /jmap Email/query+Email/get` | 0 (0 / 0 / 0) | 3 (3 / 3 / 3) |
| API requests, cold load | 27 (26 / 27 / 27) | 24 (24 / 24 / 24) |
| API requests, warm load | 21 (20 / 21 / 21) | 21 (21 / 21 / 21) |
| Cold ready ms | 1560 (2109 / 1361 / 1211) | 1186 (1246 / 1142 / 1170) |
| Idle TBT ms / min | 16 (10 / 19 / 20) | 14 (18 / 11 / 13) |
