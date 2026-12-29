### Renders per interaction (render pass, unminified build)

| Interaction | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| Calendar: open event | 1,504 | 1,472 (-2%) | 2,219 (+48%) | 1,472 (-2%) |
| Calendar: next period ×3 | 9,058 | 8,264 (-9%) | 8,224 (-9%) | 7,477 (-17%) |
| Contacts: sidebar click (2 clicks) | 5,044 | 3,957 (-22%) | 3,957 (-22%) | 3,103 (-38%) |
| Contacts: open contact | 4,940 | 4,205 (-15%) | 4,205 (-15%) | 3,564 (-28%) |
| Contacts: open next contact | 6,573 | 5,588 (-15%) | 5,588 (-15%) | 4,947 (-25%) |
| Tasks: sidebar click (2 clicks) | 6,025 | 5,311 (-12%) | 5,311 (-12%) | 5,311 (-12%) |
| Tasks: open task | 123,385 | 121,968 (-1%) | 12,469 (-90%) | 12,033 (-90%) |
| Tasks: open other task | 135,973 | 134,310 (-1%) | 12,718 (-91%) | 15,802 (-88%) |
| Notes: sidebar click (2 clicks) | 4,178 | 3,717 (-11%) | 3,717 (-11%) | 3,717 (-11%) |
| Notes: open note | 4,169 | 3,566 (-14%) | 3,566 (-14%) | 3,561 (-15%) |
| Notes: open other note | 7,781 | 6,680 (-14%) | 6,680 (-14%) | 6,588 (-15%) |
| Notes: typing, renders per key | 69 | 62 (-10%) | 62 (-10%) | 62 (-10%) |
| Drive: sidebar click (2 clicks) | 27,342 | 14,356 (-47%) | 14,356 (-47%) | – |
| Drive: scroll folder (grid) | 305,040 | 301,690 (-1%) | 298,692 (-2%) | – |
| Drive: clear search | 109,293 | 108,939 (-0%) | 108,939 (-0%) | – |
| Drive: select file | – | – | – | – |
| Docs home: sidebar click (2 clicks) | 10,259 | 9,552 (-7%) | 10,304 (+0%) | – |
| Docs home: scroll list | 35,378 | 42,113 (+19%) | 40,322 (+14%) | – |
| Docs editor: typing at top, per key | 2,891 | 1,098 (-62%) | 1,078 (-63%) | – |
| Docs editor: typing deep, per key | 2,788 | 1,085 (-61%) | 1,061 (-62%) | – |
| Sheets: arrow down ×30 | 47,902 | 46,662 (-3%) | 46,662 (-3%) | – |
| Sheets: type in cell | 3,582 | 3,502 (-2%) | 3,502 (-2%) | – |
| Chat: composer typing, per key | 59 | 34 (-42%) | 34 (-42%) | – |
| Mail: sidebar click (2 clicks) | – | 2,803 | 2,803 | – |
| Mail: open thread | – | 4,059 | 992 | – |
| Mail: open other thread | – | 1,734 | 842 | – |
| Mail: compose typing, per key | – | 26 | 26 | – |

### Idle renders per 20 s (render pass)

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 2,232 | 1,602 (-28%) | 1,602 (-28%) | – |
| calendar | 13,580 | 14,039 (+3%) | 13,292 (-2%) | 8,832 (-35%) |
| contacts | 29,789 | 25,414 (-15%) | 25,414 (-15%) | 21,033 (-29%) |
| notes | 20 | 20 (+0%) | 20 (+0%) | 20 (+0%) |
| tasks | 20 | 20 (+0%) | 20 (+0%) | 20 (+0%) |
| drive | 8,036 | 5,698 (-29%) | 5,698 (-29%) | – |
| docs-home | 31,428 | 28,566 (-9%) | 28,566 (-9%) | – |
| docs-long | 4,045 | 1,783 (-56%) | 1,783 (-56%) | – |
| sheets-home | 31,122 | 28,530 (-8%) | 33,285 (+7%) | – |
| sheets-big | 1,465 | 1,425 (-3%) | 1,425 (-3%) | – |
| meet-home | 561 | 0 (-100%) | 0 (-100%) | – |
| meet-channel | 1,526 | 1,322 (-13%) | 1,322 (-13%) | – |
| mail | – | 3,513 | 2,380 | – |
| settings | 0 | 0 | 0 | – |

### Load (timing pass, production build)


**Cold ready ms**

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 385 | 311 (-19%) | 264 (-31%) | – |
| calendar | 12,543 | 11,508 (-8%) | 8,945 (-29%) | 8,890 (-29%) |
| contacts | 1,174 | 1,237 (+5%) | 1,130 (-4%) | 1,062 (-10%) |
| notes | 426 | 439 (+3%) | 356 (-16%) | 402 (-6%) |
| tasks | 11,681 | 9,072 (-22%) | 9,172 (-21%) | 9,759 (-16%) |
| drive | 5,931 | 5,274 (-11%) | 5,600 (-6%) | – |
| docs-home | 5,952 | 5,411 (-9%) | 5,240 (-12%) | – |
| docs-long | 4,022 | 4,071 (+1%) | 3,841 (-5%) | – |
| sheets-home | 5,695 | 5,657 (-1%) | 5,056 (-11%) | – |
| sheets-big | 1,821 | 1,931 (+6%) | 1,147 (-37%) | – |
| meet-home | 525 | 634 (+21%) | 457 (-13%) | – |
| meet-channel | 628 | 843 (+34%) | 571 (-9%) | – |
| mail | – | 1,300 | 1,140 | – |
| settings | 331 | 301 (-9%) | 248 (-25%) | – |

**Warm ready ms**

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 311 | 317 (+2%) | 308 (-1%) | – |
| calendar | 3,242 | 2,979 (-8%) | 1,663 (-49%) | 1,636 (-50%) |
| contacts | 1,159 | 806 (-30%) | 751 (-35%) | 802 (-31%) |
| notes | 333 | 312 (-6%) | 311 (-7%) | 401 (+20%) |
| tasks | 678 | 698 (+3%) | 668 (-1%) | 717 (+6%) |
| drive | 1,293 | 1,214 (-6%) | 1,186 (-8%) | – |
| docs-home | 1,323 | 1,334 (+1%) | 1,232 (-7%) | – |
| docs-long | 3,638 | 3,436 (-6%) | 2,927 (-20%) | – |
| sheets-home | 1,200 | 1,269 (+6%) | 648 (-46%) | – |
| sheets-big | 1,368 | 1,804 (+32%) | 942 (-31%) | – |
| meet-home | 351 | 458 (+30%) | 353 (+1%) | – |
| meet-channel | 363 | 476 (+31%) | 368 (+1%) | – |
| mail | – | 1,132 | 1,130 | – |
| settings | 278 | 256 (-8%) | 223 (-20%) | – |

**Cold TBT ms**

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 48 | 56 (+17%) | 16 (-67%) | – |
| calendar | 5,255 | 5,267 (+0%) | 1,680 (-68%) | 1,598 (-70%) |
| contacts | 61 | 49 (-20%) | 38 (-38%) | 31 (-49%) |
| notes | 7,561 | 673 (-91%) | 664 (-91%) | 743 (-90%) |
| tasks | 86 | 49 (-43%) | 48 (-44%) | 87 (+1%) |
| drive | 226 | 130 (-42%) | 151 (-33%) | – |
| docs-home | 266 | 152 (-43%) | 89 (-67%) | – |
| docs-long | 2,764 | 2,811 (+2%) | 2,716 (-2%) | – |
| sheets-home | 90 | 101 (+12%) | 48 (-47%) | – |
| sheets-big | 746 | 793 (+6%) | 428 (-43%) | – |
| meet-home | 127 | 155 (+22%) | 88 (-31%) | – |
| meet-channel | 156 | 270 (+73%) | 104 (-33%) | – |
| mail | – | 44 | 35 | – |
| settings | 29 | 13 (-55%) | 9 (-69%) | – |

**Warm TBT ms**

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 25 | 65 (+160%) | 1 (-96%) | – |
| calendar | 5,090 | 5,688 (+12%) | 1,579 (-69%) | 1,286 (-75%) |
| contacts | 838 | 579 (-31%) | 513 (-39%) | 608 (-27%) |
| notes | 3,133 | 2,188 (-30%) | 1,302 (-58%) | 968 (-69%) |
| tasks | 60 | 46 (-23%) | 85 (+42%) | 65 (+8%) |
| drive | 278 | 532 (+91%) | 494 (+78%) | – |
| docs-home | 154 | 80 (-48%) | 55 (-64%) | – |
| docs-long | 2,435 | 2,224 (-9%) | 1,892 (-22%) | – |
| sheets-home | 47 | 69 (+47%) | 24 (-49%) | – |
| sheets-big | 582 | 779 (+34%) | 439 (-25%) | – |
| meet-home | 41 | 273 (+566%) | 126 (+207%) | – |
| meet-channel | 111 | 192 (+73%) | 101 (-9%) | – |
| mail | – | 21 | 14 | – |
| settings | 7 | 0 (-100%) | 0 (-100%) | – |

**Idle TBT per minute (timing pass, 60 s)**

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 721 | 637 (-12%) | 41 (-94%) | – |
| calendar | 21,930 | 15,082 (-31%) | 453 (-98%) | 536 (-98%) |
| contacts | 3,892 | 2,886 (-26%) | 2,662 (-32%) | 2,646 (-32%) |
| notes | 0 | 0 | 0 | 0 |
| tasks | 153 | 152 (-1%) | 0 (-100%) | 0 (-100%) |
| drive | 0 | 0 | 98 | – |
| docs-home | 240 | 8 (-97%) | 0 (-100%) | – |
| docs-long | 0 | 0 | 0 | – |
| sheets-home | 138 | 142 (+3%) | 0 (-100%) | – |
| sheets-big | 0 | 205 | 0 | – |
| meet-home | 0 | 0 | 0 | – |
| meet-channel | 0 | 0 | 0 | – |
| mail | – | 0 | 0 | – |
| settings | 0 | 0 | 0 | – |

### API requests per load (timing pass)

| View | spike cold / warm (dup cold / warm) | main cold / warm (dup cold / warm) | main+wave1 cold / warm (dup cold / warm) | +3289 cold / warm (dup cold / warm) |
|---|---:|---:|---:|---:|
| home | 39 / 35 (20 / 19) | 39 / 37 (20 / 21) | 45 / 41 (26 / 25) | – / – (– / –) |
| calendar | 54 / 24 (36 / 9) | 54 / 25 (36 / 11) | 55 / 37 (37 / 22) | 55 / 38 (37 / 23) |
| contacts | 22 / 20 (7 / 9) | 22 / 19 (7 / 8) | 22 / 19 (7 / 8) | 22 / 19 (7 / 8) |
| notes | 23 / 18 (4 / 3) | 23 / 18 (4 / 3) | 23 / 19 (4 / 3) | 23 / 20 (4 / 4) |
| tasks | 35 / 13 (19 / 2) | 30 / 13 (15 / 2) | 22 / 13 (7 / 2) | 22 / 13 (7 / 2) |
| drive | 33 / 25 (15 / 11) | 33 / 25 (15 / 12) | 34 / 24 (16 / 11) | – / – (– / –) |
| docs-home | 27 / 20 (8 / 5) | 27 / 20 (8 / 5) | 27 / 19 (8 / 4) | – / – (– / –) |
| docs-long | 30 / 24 (6 / 2) | 30 / 26 (6 / 4) | 30 / 27 (6 / 4) | – / – (– / –) |
| sheets-home | 27 / 19 (8 / 4) | 27 / 20 (8 / 5) | 27 / 18 (8 / 4) | – / – (– / –) |
| sheets-big | 31 / 26 (6 / 3) | 31 / 26 (6 / 3) | 30 / 25 (5 / 2) | – / – (– / –) |
| meet-home | 41 / 31 (7 / 6) | 34 / 29 (7 / 8) | 36 / 31 (7 / 8) | – / – (– / –) |
| meet-channel | 41 / 30 (7 / 7) | 37 / 30 (9 / 9) | 40 / 33 (9 / 9) | – / – (– / –) |
| mail | – / – (– / –) | 28 / 21 (13 / 9) | 28 / 21 (13 / 9) | – / – (– / –) |
| settings | 15 / 11 (2 / 1) | 15 / 11 (2 / 1) | 15 / 11 (2 / 1) | – / – (– / –) |

**Idle API requests per minute (timing pass)**

| View | spike | main | main+wave1 | +3289 |
|---|---:|---:|---:|---:|
| home | 42 | 42 (+0%) | 35 (-17%) | – |
| calendar | 39 | 39 (+0%) | 40 (+3%) | 40 (+3%) |
| contacts | 46 | 46 (+0%) | 46 (+0%) | 46 (+0%) |
| notes | 23 | 23 (+0%) | 23 (+0%) | 22 (-4%) |
| tasks | 25 | 25 (+0%) | 23 (-8%) | 24 (-4%) |
| drive | 40 | 40 (+0%) | 40 (+0%) | – |
| docs-home | 39 | 39 (+0%) | 40 (+3%) | – |
| docs-long | 40 | 40 (+0%) | 39 (-2%) | – |
| sheets-home | 40 | 40 (+0%) | 40 (+0%) | – |
| sheets-big | 40 | 40 (+0%) | 39 (-2%) | – |
| meet-home | 19 | 19 (+0%) | 19 (+0%) | – |
| meet-channel | 20 | 20 (+0%) | 20 (+0%) | – |
| mail | – | 80 | 80 | – |
| settings | 19 | 19 (+0%) | 19 (+0%) | – |

### Share of renders from Tooltip*, Popper*, Presence and DropdownMenu/Menu* (render pass)

Per run: Tooltip* / Popper* / Presence / DropdownMenu+Menu* / anonymous `?` as a share of all renders in that step. Radix menus use Popper and Presence too, so Popper is shared between tooltips and menus. A share is a lower bound when the run listed only its top components (run1: top 8).

| Case | spike: renders · Tooltip / Popper / Presence / Menu / ? | main: renders · Tooltip / Popper / Presence / Menu / ? | main+wave1: renders · Tooltip / Popper / Presence / Menu / ? | +3289: renders · Tooltip / Popper / Presence / Menu / ? |
|---|---|---|---|---|
| Drive: scroll folder (grid) | 305,040 · 0% / 11% / 4% / 7% / 28% | 301,690 · 10% / 11% / 4% / 20% / 27% | 298,692 · 10% / 11% / 4% / 20% / 27% | – |
| Drive: sidebar click | 27,342 · 0% / 12% / 5% / 5% / 32% | 14,356 · 8% / 12% / 5% / 14% / 32% | 14,356 · 8% / 12% / 5% / 14% / 32% | – |
| Docs editor: typing at top | 112,731 · 16% / 15% / 6% / 0% / 32% | 42,837 · 15% / 13% / 6% / 10% / 35% | 42,024 · 15% / 13% / 6% / 10% / 35% | – |
| Docs editor: typing deep | 108,751 · 16% / 15% / 6% / 0% / 32% | 42,327 · 15% / 13% / 6% / 10% / 35% | 41,367 · 15% / 13% / 6% / 10% / 35% | – |
| Mail: compose typing | – | 1,031 · 14% / 10% / 6% / 4% / 35% | 1,031 · 14% / 10% / 6% / 4% / 35% | – |
| Idle: home | 2,232 · 5% / 9% / 3% / 0% / 37% | 1,602 · 6% / 8% / 3% / 8% / 37% | 1,602 · 6% / 8% / 3% / 8% / 37% | – |
| Idle: calendar | 13,580 · 12% / 12% / 5% / 0% / 34% | 14,039 · 19% / 12% / 5% / 6% / 34% | 13,292 · 20% / 12% / 5% / 6% / 34% | 8,832 · 20% / 12% / 5% / 6% / 34% |
| Idle: contacts | 29,789 · 0% / 5% / 4% / 0% / 31% | 25,414 · 7% / 6% / 3% / 4% / 30% | 25,414 · 7% / 6% / 3% / 4% / 30% | 21,033 · 7% / 6% / 3% / 4% / 30% |
| Idle: notes | 20 · 15% / 10% / 0% / 0% / 35% | 20 · 25% / 15% / 5% / 0% / 35% | 20 · 25% / 15% / 5% / 0% / 35% | 20 · 25% / 15% / 5% / 0% / 35% |
| Idle: tasks | 20 · 15% / 10% / 0% / 0% / 35% | 20 · 25% / 15% / 5% / 0% / 35% | 20 · 25% / 15% / 5% / 0% / 35% | 20 · 25% / 15% / 5% / 0% / 35% |
| Idle: drive | 8,036 · 9% / 10% / 6% / 0% / 34% | 5,698 · 8% / 8% / 6% / 8% / 35% | 5,698 · 8% / 8% / 6% / 8% / 35% | – |
| Idle: docs-home | 31,428 · 0% / 12% / 5% / 6% / 30% | 28,566 · 2% / 11% / 5% / 19% / 31% | 28,566 · 2% / 11% / 5% / 19% / 31% | – |
| Idle: docs-long | 4,045 · 16% / 15% / 6% / 0% / 31% | 1,783 · 15% / 12% / 6% / 10% / 35% | 1,783 · 15% / 12% / 6% / 10% / 35% | – |
| Idle: sheets-home | 31,122 · 0% / 12% / 5% / 6% / 30% | 28,530 · 2% / 11% / 5% / 19% / 31% | 33,285 · 2% / 11% / 5% / 19% / 31% | – |
| Idle: sheets-big | 1,465 · 5% / 10% / 6% / 0% / 35% | 1,425 · 11% / 10% / 6% / 8% / 35% | 1,425 · 11% / 10% / 6% / 8% / 35% | – |
| Idle: meet-home | 561 · 9% / 10% / 5% / 0% / 32% | – | – | – |
| Idle: meet-channel | 1,526 · 9% / 11% / 6% / 0% / 32% | 1,322 · 13% / 11% / 6% / 5% / 32% | 1,322 · 13% / 11% / 6% / 5% / 32% | – |
| Idle: mail | – | 3,513 · 5% / 6% / 5% / 10% / 30% | 2,380 · 6% / 7% / 5% / 10% / 30% | – |
| Idle: settings | – | – | – | – |

### Idle: top request groups per minute (timing pass)

| View | spike | main | main+wave1 | +3289 |
|---|---|---|---|---|
| contacts | POST /jmap ContactCard/get 21, GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/changes 2 | POST /jmap ContactCard/get 21, GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/changes 2 | POST /jmap ContactCard/get 21, GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/changes 2 | POST /jmap ContactCard/get 21, GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/changes 2 |
| calendar | POST /jmap ContactCard/get 20, GET /jmap/events/{types}/{closeafter}/{ping} 19 | POST /jmap ContactCard/get 20, GET /jmap/events/{types}/{closeafter}/{ping} 19 | GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/get 20 | GET /jmap/events/{types}/{closeafter}/{ping} 20, POST /jmap ContactCard/get 20 |
| docs-home | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 19 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 19 | GET /jmap/events/{types}/{closeafter}/{ping} 20, GET /files/{id}?fallback&format&path 20 | – |
| sheets-home | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | – |
| drive | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | GET /files/{id}?fallback&format&path 20, GET /jmap/events/{types}/{closeafter}/{ping} 20 | – |
| home | GET /jmap/events/{types}/{closeafter}/{ping} 19, POST /jmap CalendarEvent/get 14, POST /jmap CalendarEvent/query+CalendarEvent/get 2 | GET /jmap/events/{types}/{closeafter}/{ping} 19, POST /jmap CalendarEvent/get 14, POST /jmap TaskList/get 2 | GET /jmap/events/{types}/{closeafter}/{ping} 19, POST /jmap CalendarEvent/get 12, GET /calendars/{id}/notifications 1 | – |
| mail | – | POST /jmap Email/query+Email/get+Email/query 21, POST /jmap Mailbox/get 20, POST /jmap Email/changes 20 | POST /jmap Email/query+Email/get+Email/query 21, POST /jmap Mailbox/get 20, POST /jmap Email/changes 20 | – |
