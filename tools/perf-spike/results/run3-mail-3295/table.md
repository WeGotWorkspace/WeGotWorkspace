| Idle API requests per minute | main: mean (runs) | #3295: mean (runs) |
|---|---:|---:|
| **Total** | 79 (79 / 79 / 79) | 38 (37 / 39 / 39) |
| `POST /jmap Mailbox/get` | 20 (20 / 20 / 20) | 0 (0 / 0 / 0) |
| `POST /jmap Email/query+Email/get+Email/query` | 20 (20 / 20 / 20) | 10 (9 / 10 / 10) |
| `POST /jmap Email/changes` | 20 (20 / 20 / 20) | 10 (9 / 10 / 10) |
| `GET /jmap/events/{types}/{closeafter}/{ping}` | 19 (19 / 19 / 19) | 19 (19 / 19 / 19) |
| API requests, cold load | 27 (27 / 27 / 27) | 25 (25 / 25 / 25) |
| API requests, warm load | 20 (21 / 20 / 20) | 20 (21 / 20 / 20) |
| Cold ready ms | 1388 (1819 / 1134 / 1212) | 1157 (1162 / 1135 / 1173) |
| Idle TBT ms / min | 2 (5 / 0 / 1) | 19 (0 / 0 / 56) |
