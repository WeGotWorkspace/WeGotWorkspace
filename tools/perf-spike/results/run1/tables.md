### Load (production build, timing pass)

Ready = route start until the view's own content shows (first event, row, cell, doc text). TBT and long tasks run from navigation until 3 s after ready. Requests count what reached the server; assets = static files (incl. the service worker's precache on a cold start).

| View | Cold ready ms | Cold LCP | Cold TBT | Longest task | Warm ready ms | Warm TBT | API req cold / warm | Asset req cold | Duplicate API req cold / warm | Renders cold (commits) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 385 | 452 | 48 | 98 | 311 | 25 | 39 / 35 | 282 | 20 / 19 | 4661 (22) |
| calendar | 12543 | 840 | 5255 | 1992 | 3242 | 5090 | 54 / 24 | 341 | 36 / 9 | 10238 (35) |
| contacts | 1174 | 944 | 61 | 92 | 1159 | 838 | 22 / 20 | 327 | 7 / 9 | 8966 (35) |
| notes | 426 | 2876 | 7561 | 6743 | 333 | 3133 | 23 / 18 | 340 | 4 / 3 | 5090 (26) |
| tasks | 11681 | 612 | 86 | 111 | 678 | 60 | 35 / 13 | 361 | 19 / 2 | 10012 (33) |
| drive | 5931 | 5616 | 226 | 122 | 1293 | 278 | 33 / 25 | 335 | 15 / 11 | 35076 (52) |
| docs-home | 5952 | 5700 | 266 | 121 | 1323 | 154 | 27 / 20 | 354 | 8 / 5 | 21640 (45) |
| docs-long | 4022 | 3264 | 2764 | 1109 | 3638 | 2435 | 30 / 24 | 356 | 6 / 2 | 24815 (42) |
| sheets-home | 5695 | 5284 | 90 | 109 | 1200 | 47 | 27 / 19 | 347 | 8 / 4 | 20677 (44) |
| sheets-big | 1821 | 1760 | 746 | 587 | 1368 | 582 | 31 / 26 | 350 | 6 / 3 | 10909 (34) |
| meet-home | 525 | 700 | 127 | 142 | 351 | 41 | 41 / 31 | 353 | 7 / 6 | 7996 (34) |
| meet-channel | 628 | 780 | 156 | 192 | 363 | 111 | 41 / 30 | 355 | 7 / 7 | 9665 (41) |
| settings | 331 | 508 | 29 | 79 | 278 | 7 | 15 / 11 | 283 | 2 / 1 | 2565 (16) |

### Interactions

Timing columns from the timing pass, renders from the render pass (same steps, separate run). Worst / p75 event = Event Timing duration per interaction (INP-like, input to next paint). Renders = component functions that ran (React fibers with PerformedWork).

| View | Step | Wall ms | TBT | Long tasks | Longest | Worst event | p75 event | Renders | Commits | API req |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| calendar | next period x3 | 8514 | 6801 | 13 | 2028 | 2072 | 2072 | 9058 | 20 | 6 |
| calendar | switch to list view | 2656 | 869 | 4 | 374 | 408 | 408 | 12481 | 17 | 2 |
| calendar | scroll list | 2525 | 0 | 0 | 0 | 0 | 0 | 1489 | 2 | 5 |
| calendar | back to calendar view | 3980 | 1838 | 4 | 1357 | 1384 | 1384 | 4788 | 11 | 4 |
| calendar | open event | 2052 | 484 | 2 | 394 | 16 | 16 | 1504 | 2 | 2 |
| contacts | sidebar click | 3479 | 88 | 3 | 83 | 112 | 112 | 5044 | 17 | 3 |
| contacts | scroll list | 3764 | 155 | 2 | 142 | 0 | 0 | 5684 | 49 | 3 |
| contacts | type search 'adams' | 1365 | 0 | 0 | 0 | 40 | 32 | 1282 | 10 | 0 |
| contacts | clear search | 814 | 83 | 1 | 133 | 24 | 24 | 688 | 4 | 0 |
| contacts | open contact | 1869 | 0 | 0 | 0 | 32 | 32 | 4940 | 15 | 2 |
| contacts | open next contact | 1864 | 106 | 1 | 156 | 40 | 40 | 6573 | 17 | 2 |
| notes | scroll list | 3518 | 0 | 0 | 0 | 0 | 0 | 1138 | 105 | 1 |
| notes | type search 'review' | 1395 | 0 | 0 | 0 | 16 | 16 | 795 | 9 | 1 |
| notes | clear search | 816 | 0 | 0 | 0 | 16 | 16 | 651 | 4 | 0 |
| notes | open note | 2429 | 12 | 1 | 62 | 32 | 32 | 4169 | 27 | 8 |
| notes | type 40 chars in note | 4655 | 0 | 0 | 0 | 24 | 16 | 2697 | 88 | 2 |
| notes | open other note | 2393 | 686 | 1 | 736 | 40 | 40 | 7781 | 29 | 12 |
| notes | sidebar click | – | – | – | – | – | – | 4178 | 14 | – |
| tasks | scroll list | 3551 | 0 | 0 | 0 | 0 | 0 | 10705 | 80 | 3 |
| tasks | type search 'review' | 1405 | 0 | 0 | 0 | 16 | 16 | 2200 | 9 | 0 |
| tasks | clear search | 816 | 0 | 0 | 0 | 16 | 16 | 2080 | 4 | 1 |
| tasks | open task | 2368 | 407 | 5 | 232 | 24 | 24 | 123385 | 45 | 14 |
| tasks | open other task | 2414 | 327 | 5 | 199 | 72 | 72 | 135973 | 65 | 18 |
| tasks | switch to board | 3868 | 903 | 1 | 953 | 984 | 984 | 31046 | 2 | 4 |
| tasks | switch to list | 3209 | 273 | 3 | 295 | 320 | 320 | 61495 | 20 | 7 |
| tasks | sidebar click | – | – | – | – | – | – | 6025 | 13 | – |
| drive | scroll folder (grid) | 4605 | 51 | 2 | 84 | 0 | 0 | 305040 | 78 | 2 |
| drive | switch to list view | 2176 | 502 | 2 | 514 | 112 | 112 | 7987 | 5 | 2 |
| drive | scroll folder (list) | 3752 | 45 | 2 | 73 | 0 | 0 | 18240 | 6 | 2 |
| drive | type search 'audit' | 1338 | 33 | 1 | 83 | 24 | 24 | 24890 | 11 | 2 |
| drive | clear search | 821 | 0 | 0 | 0 | 0 | 0 | 109293 | 5 | 0 |
| drive | sidebar click | 3749 | 1865 | 5 | 1429 | 48 | 48 | 27342 | 20 | 3 |
| drive | select file | selector failed | | | | | | | | |
| docs-home | scroll list | 2558 | 21 | 1 | 71 | 0 | 0 | 35378 | 33 | 2 |
| docs-home | type search 'doc' | 1327 | 6 | 1 | 56 | 24 | 24 | 9258 | 14 | 7 |
| docs-home | sidebar click | 3320 | 0 | 1 | 50 | 32 | 32 | 10259 | 15 | 16 |
| docs-long | type 40 chars at top | 12760 | 6046 | 50 | 216 | 304 | 208 | 112731 | 134 | 13 |
| docs-long | scroll document | 3934 | 301 | 2 | 224 | 0 | 0 | 42197 | 41 | 6 |
| docs-long | type 40 chars deep in doc | 15170 | 9042 | 67 | 336 | 520 | 328 | 108751 | 154 | 14 |
| sheets-big | arrow down x30 | 2867 | 0 | 0 | 0 | 40 | 32 | 47902 | 77 | 0 |
| sheets-big | type in cell | 1390 | 17 | 1 | 67 | 80 | 80 | 3582 | 9 | 1 |
| sheets-big | scroll grid | 3879 | 232 | 3 | 186 | 0 | 0 | 2910 | 40 | 4 |
| meet-channel | type 40 chars in composer | 4639 | 8 | 1 | 58 | 32 | 24 | 2292 | 6 | 2 |
| meet-channel | scroll history up | 5753 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 |

### Idle

Timing pass: 60 s after the interactions. Render pass: 20 s. Requests are per minute.

| View | API req / min | Top request groups (per min) | TBT / min | Long tasks / min | Renders / 20 s (commits) | Top components at idle |
|---|---:|---|---:|---:|---:|---|
| home | 42 | GET /jmap/events/{types}/{closeafter}/{ping} 19, POST /jmap CalendarEvent/get 14, POST /jmap CalendarEvent/query+CalendarEvent/get 2 | 721 | 12 | 2232 (7) | ? 833, DashboardRowItem 77, Popper 70 |
| calendar | 39 | POST /jmap ContactCard/get 20, GET /jmap/events/{types}/{closeafter}/{ping} 19 | 21930 | 93 | 13580 (18) | ? 4648, Presence 746, TooltipProvider 666 |
| contacts | 46 | POST /jmap ContactCard/get 21, GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/changes 2 | 3892 | 22 | 29789 (46) | ? 9224, ContactsListRow2 1366, Presence 1104 |
| notes | 23 | GET /jmap/events/{types}/{closeafter}/{ping} 20, GET /rooms/{id}/events?peerId&sig&since 2, POST /rooms/{id}/participants/66db92713c6c8324 1 | 0 | 0 | 20 (1) | ? 7, CollabSessionPresence 1, DocsCollabPresenceChrome 1 |
| tasks | 25 | GET /jmap/events/{types}/{closeafter}/{ping} 20, GET /rooms/{id}/events?peerId&sig&since 4, POST /rooms/{id}/participants/dbb4ef854615dab2 1 | 153 | 2 | 20 (1) | ? 7, CollabSessionPresence 1, DocsCollabPresenceChrome 1 |
| drive | 40 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | 0 | 0 | 8036 (14) | ? 2758, Presence 462, TooltipProvider 336 |
| docs-home | 39 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 19 | 240 | 10 | 31428 (18) | ? 9576, Presence 1548, Popper 1224 |
| docs-long | 40 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | 0 | 0 | 4045 (2) | ? 1255, TooltipProvider 306, Presence 230 |
| sheets-home | 40 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | 138 | 2 | 31122 (18) | ? 9450, Presence 1530, Popper 1206 |
| sheets-big | 40 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | 0 | 0 | 1465 (1) | ? 506, Presence 83, GridRow2 52 |
| meet-home | 19 | GET /jmap/events/{types}/{closeafter}/{ping} 19 | 0 | 0 | 561 (2) | ? 182, Presence 29, TooltipProvider 24 |
| meet-channel | 20 | GET /jmap/events/{types}/{closeafter}/{ping} 20 | 0 | 0 | 1526 (3) | ? 494, Presence 86, TooltipProvider 62 |
| settings | 19 | GET /jmap/events/{types}/{closeafter}/{ping} 19 | 0 | 0 | 0 (0) |  |

### Navigation between apps (timing pass)

Clicks in the app rail. `shown` = the app's sidebar title is visible; `settled` = network idle. First round loads each route chunk, second round is a warm switch.

| Switch | Shown ms | Settled ms | TBT | Longest task | Renders | API req | Asset req |
|---|---:|---:|---:|---:|---:|---:|---:|
| first → Calendar | 419 | 15422 | 11429 | 2046 | 0 | 37 | 0 |
| first → Contacts | 1831 | 2969 | 1707 | 1368 | 0 | 6 | 0 |
| first → Notes | 178 | 179 | 1 | 51 | 0 | 5 | 0 |
| first → Tasks | 234 | 235 | 76 | 110 | 0 | 1 | 0 |
| first → Drive | 141 | 142 | 0 | 0 | 0 | 6 | 0 |
| first → Docs | 176 | 177 | 0 | 0 | 0 | 6 | 0 |
| first → Sheets | 140 | 141 | 0 | 0 | 0 | 3 | 0 |
| first → Meet | 155 | 156 | 25 | 75 | 0 | 4 | 0 |
| first → Dashboard | failed | | | | | | |
| second → Calendar | 162 | 163 | 43 | 93 | 0 | 5 | 0 |
| second → Contacts | 347 | 352 | 116 | 166 | 0 | 0 | 0 |
| second → Notes | 106 | 106 | 0 | 0 | 0 | 2 | 0 |
| second → Tasks | 160 | 161 | 13 | 63 | 0 | 3 | 0 |
| second → Drive | 113 | 114 | 0 | 0 | 0 | 6 | 0 |
| second → Docs | 201 | 202 | 183 | 205 | 0 | 6 | 0 |
| second → Sheets | 111 | 112 | 3 | 53 | 0 | 4 | 0 |
| second → Meet | 108 | 108 | 7 | 57 | 0 | 2 | 0 |
| second → Dashboard | failed | | | | | | |

### Navigation between apps (renders pass)

Clicks in the app rail. `shown` = the app's sidebar title is visible; `settled` = network idle. First round loads each route chunk, second round is a warm switch.

| Switch | Shown ms | Settled ms | TBT | Longest task | Renders | API req | Asset req |
|---|---:|---:|---:|---:|---:|---:|---:|
| first → Calendar | 560 | 15564 | 12473 | 2147 | 13732 | 41 | 0 |
| first → Contacts | 1591 | 2125 | 1410 | 1302 | 2755 | 2 | 0 |
| first → Notes | 153 | 154 | 3 | 53 | 1491 | 5 | 0 |
| first → Tasks | 129 | 131 | 0 | 0 | 2401 | 1 | 0 |
| first → Drive | 407 | 407 | 59 | 109 | 4063 | 6 | 0 |
| first → Docs | 121 | 122 | 0 | 0 | 4010 | 6 | 0 |
| first → Sheets | 144 | 145 | 0 | 0 | 4297 | 3 | 0 |
| first → Meet | 153 | 153 | 16 | 66 | 1323 | 3 | 0 |
| first → Dashboard | failed | | | | | | |
| second → Calendar | 176 | 176 | 48 | 98 | 2598 | 4 | 0 |
| second → Contacts | 151 | 151 | 45 | 95 | 1658 | 1 | 0 |
| second → Notes | 101 | 102 | 0 | 0 | 1289 | 1 | 0 |
| second → Tasks | 104 | 104 | 0 | 0 | 1835 | 2 | 0 |
| second → Drive | 146 | 147 | 7 | 57 | 4062 | 6 | 0 |
| second → Docs | 128 | 128 | 6 | 56 | 4919 | 8 | 0 |
| second → Sheets | 252 | 252 | 1 | 51 | 4734 | 4 | 0 |
| second → Meet | 124 | 125 | 3 | 53 | 1322 | 2 | 0 |
| second → Dashboard | failed | | | | | | |

### Lighthouse, desktop preset

| View | Score | FCP | LCP | TBT | TTI | Speed Index | CLS | Requests | Transfer KiB | Unused JS KiB | Main thread ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 66 | 158 | 776 | 1363 | 2771 | 1291 | 0.096 | 97 | 15751 | 0 | 4468 |
| calendar | 52 | 1044 | 1610 | 27512 | 31851 | 10379 | 0 | 152 | 20163 | 48 | 37012 |
| contacts | 93 | 662 | 1396 | 44 | 1396 | 900 | 0.104 | 83 | 1009 | 22 | 1452 |
| notes | 45 | 686 | 5070 | 7860 | 9088 | 1515 | 0.009 | 104 | 4893 | 35 | 10179 |
| tasks | 89 | 893 | 1437 | 33 | 1437 | 2420 | 0 | 129 | 2381 | 272 | 1480 |
| drive | 48 | 668 | 2678 | 1196 | 3324 | 3242 | 0.001 | 128 | 2669 | 0 | 7249 |
| docs-home | 55 | 782 | 3190 | 550 | 3190 | 1921 | 0.004 | 123 | 2611 | 204 | 5149 |
| docs-long | 49 | 884 | 2629 | 1500 | 3622 | 2355 | 0.076 | 122 | 1325 | 185 | 4816 |
| sheets-home | 78 | 638 | 2652 | 192 | 2652 | 1457 | 0.001 | 109 | 2019 | 0 | 2428 |
| sheets-big | 61 | 828 | 3159 | 447 | 3159 | 1316 | 0 | 116 | 4350 | 419 | 2621 |
| meet-channel | 90 | 1157 | 1705 | 49 | 2252 | 1416 | 0.026 | 165 | 15367 | 253 | 3266 |
| settings | 100 | 359 | 587 | 0 | 587 | 405 | 0 | 33 | 194 | 0 | 482 |

### Lighthouse, mobile preset (simulated 4x CPU, slow 4G)

| View | Score | FCP | LCP | TBT | TTI | Speed Index | CLS | Requests | Transfer KiB | Unused JS KiB | Main thread ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| home | 51 | 385 | 3408 | 7014 | 9409 | 1078 | 0.218 | 94 | 15750 | 0 | 15917 |
| calendar | 27 | 4319 | 118986 | 120393 | 129394 | 29682 | 0 | 154 | 20163 | 48 | 148678 |
| contacts | 42 | 2649 | 6356 | 436 | 6356 | 2649 | 0.486 | 81 | 1009 | 22 | 4769 |
| notes | 35 | 3613 | 29935 | 14560 | 29935 | 4562 | 0.058 | 101 | 5299 | 264 | 42008 |
| tasks | no LCP | 3450 | None | None | 0 | 6695 | 0 | 120 | 2376 | 0 | 6763 |
| drive | 42 | 2401 | 13855 | 3701 | 13855 | 3275 | 0.007 | 104 | 2142 | 288 | 15526 |
| docs-home | 42 | 2452 | 14322 | 4011 | 14322 | 2598 | 0.007 | 117 | 2087 | 0 | 20536 |
| docs-long | 28 | 4070 | 13456 | 10896 | 20285 | 10782 | 0.024 | 120 | 1323 | 206 | 25514 |
| sheets-home | 40 | 4222 | 17789 | 1273 | 17789 | 4222 | 0.007 | 109 | 2801 | 436 | 9923 |
| sheets-big | 37 | 3637 | 7223 | 2980 | 7523 | 4601 | 0 | 116 | 4350 | 419 | 10994 |
| meet-channel | 40 | 5389 | 8224 | 713 | 12424 | 5389 | 0.127 | 164 | 15366 | 253 | 14742 |
| settings | 90 | 1451 | 2644 | 284 | 2644 | 1451 | 0 | 33 | 194 | 0 | 2516 |
