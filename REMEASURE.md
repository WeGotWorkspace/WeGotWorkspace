# Re-measure after Mail's shared render fixes (#3263)

Measurement only: no product code changes. Parent: Epic #2780. Spike this repeats: branch
`claude/magical-davinci-nduxpc` (`RESULTS.md`, `RECOMMENDATION.md`, `tools/perf-spike/results/run1/`).

Files:

| Path | What |
|---|---|
| `tools/perf-spike/results/run2/main/` | timing + render pass on `main` at `82a2a368` |
| `tools/perf-spike/results/run2/main-wave1/` | the same on `82a2a368` + #3279 + #3280 + #3281 |
| `tools/perf-spike/results/run2/main-wave1-3289/` | the same + #3289 (Calendar, Contacts, Notes, Tasks only) |
| `tools/perf-spike/results/run2/summary.md` | per-app summary, spike → main → main+wave1 |
| `tools/perf-spike/results/run2/summary-3289.md` | per-app summary, main → main+wave1 → +3289 |
| `tools/perf-spike/results/run2/tables.md` | every metric, all four runs side by side, with % change against the spike |

## What changed in the tooling since run1

- `measure.spec.ts`: a `mail` scenario (sidebar click, scroll, search, open two threads, type 39 characters in a new email), and the top 60 components per step instead of 8. Run1 shares are therefore lower bounds where a family was outside its top 8. Every other scenario and step is unchanged.
- `probe.js`: keeps the top 60 component names (was 15). The counting itself is unchanged.
- `seed-mail.spec.ts`: connects admin's Mail to the alice mailbox of a local test Dovecot.
- `run-passes.sh`: the timing pass and the render pass only (no Lighthouse), with the preview ports as variables.
- `compare.py`, `summary.py`, `compare_lib.py`: the tables in this file.

## Reproduce

The spike README recipe (`tools/perf-spike/README.md`), the same seed, plus Mail:

1. A Dovecot built from `docker/dovecot/` on ports 1993/1143, with the SMTP relay on 1465. In this container the Docker build could not reach apt, so Dovecot ran on the host with the same config and the ports changed.
2. `WGW_IMIP_ALLOW_PRIVATE_HOSTS=true` in `packages/api/.env`.
3. Fill the alice mailbox and connect admin's Mail to it:

```bash
php packages/api/scripts/seed-dev-big-mailbox.php alice@example.test alice-imap-test 5000 30
```

```bash
cd tools/perf-spike && npx playwright test seed-mail.spec.ts --reporter=line
```

Build each variant twice (minified and unminified), serve each with `vite preview` on its own port pair, then:

```bash
SPIKE_OUT=/tmp/run SPIKE_CHANNEL=<chat-spike-general-id> SPIKE_PORT_MIN=4173 SPIKE_PORT_NOMIN=4174 tools/perf-spike/run-passes.sh
```

```bash
python3 tools/perf-spike/compare.py spike=tools/perf-spike/results/run1 main=<run-dir> main+wave1=<run-dir>
```

Every pass ran one at a time on the 4 vCPUs. Builds never overlapped a pass.

## Comment posted on #2780

## Re-measure after Mail's shared render fixes (#3263)

The spike's render pass and timing pass (`tools/perf-spike/`), re-run with the same seed. Three builds were measured in the same container on the same data:

- **spike**: `main` at `7ddc7460`, from `results/run1` of the 2026-12-29 spike.
- **main**: `main` at `82a2a368`. It includes #3060 (Mail and its shared render fixes).
- **main+wave1**: `82a2a368` merged with the open wave-1 PRs #3279 (`8fa32450`), #3280 (`9a063316`) and #3281 (`27bcd0ba`).
- **+3289**: main+wave1 plus #3289, the PR for #3268 (`39692c40`). It opened during the run, so it covers Calendar, Contacts, Notes and Tasks only.

**Read this first:**

- The numbers are relative: one 4-vCPU cloud container, the PHP built-in server with 4 workers and SQLite. They are not device timings. Compare columns with each other.
- Render counts repeat exactly between builds for code a PR does not touch: Contacts, Drive and Sheets are identical in main and main+wave1. A render delta is therefore real.
- Timing values under about 300 ms, and request counts inside the ready + 3 s window, move with timing. A faster main thread lets background syncs land inside the window.
- **Mail is new in this run.** It runs against a local test Dovecot, with the alice mailbox filled by `seed-dev-big-mailbox.php` (5000 messages, 30 folders). It has no spike column. Its counts are not comparable with the Mail reference in `RESULTS.md`, which came from different data and a different counter.
- **Track 2 at measurement time:** none of #3243, #3242 and #3251 was on the measured `main` (`82a2a368`). #3242 merged later the same day, after this run. The request part is therefore still the pre-track-2 state, and the repeat after track 2 lands is still due.

### Headline

- **Docs typing: −62%** (2,891 → 1,098 renders per key). Chat composer: −42% (59 → 34 per key). Drive sidebar click: −47% (27.3k → 14.4k). Idle in the Docs editor: −56%. This is Mail's shared format bar and sidebar work.
- **Contacts, Notes and Tasks: only −1 to −22%** on sidebar clicks and opens (Tasks open −1%). Drive grid scroll (≈300k renders) and Sheets are unchanged.
- **Background sync is untouched.** Idle renders during sync moved −9 to −29% (Calendar +3%). Idle requests are identical (39–46 per minute per tab).
- **Requests per load are unchanged by Mail's fixes.** The only drop on `main` is Tasks cold, 35 → 30 requests.
- **Wave 1 combined:**
  - Calendar: cold TBT −68% (5.3 s → 1.7 s), idle TBT 15.1 s → 0.45 s per minute, warm ready −44%.
  - Tasks: opening a task −90% (128k → 12.6k renders); cold requests 30 → 22, duplicates 15 → 7.
  - #3289 on top: Calendar idle renders −37% (14.0k → 8.8k), Contacts idle −17%, Contacts sidebar click and opens −13 to −22%.
- **Mail idles at 80 API requests per minute.** That is the push stream plus its paced background fill (`Mailbox/get` + `Email/changes` + `Email/query` about 20 times a minute each). One idle Mail tab on a fresh device is above the 60-per-minute line on its own.
- **Notes:** the spike's 6.7 s seeding long task does not appear on `main` in this scenario. The longest cold task is 432 ms and cold TBT is 673 ms, against 7.6 s in the spike. #3279's effect is therefore not visible in cold TBT here. Warm TBT drops 2,188 → 1,302 ms with wave 1, and to 968 ms with #3289 on top.

### Per app: spike → main → main+wave1

**Renders** (render pass; sidebar = two clicks; open = mean of the two opens; typing = per key, Sheets = one 5-key cell edit)

| App | Sidebar click | Open item | Idle / 20 s | Typing |
|---|---|---|---|---|
| Calendar | – | 1,504 → 1,472 → 2,219 | 13.6k → 14.0k → 13.3k | – |
| Contacts | 5,044 → 3,957 → 3,957 | 5,756 → 4,896 → 4,896 | 29.8k → 25.4k → 25.4k | – |
| Tasks | 6,025 → 5,311 → 5,311 | 129.7k → 128.1k → 12.6k | 20 → 20 → 20 | – |
| Notes | 4,178 → 3,717 → 3,717 | 5,975 → 5,123 → 5,123 | 20 → 20 → 20 | 69 → 62 → 62 |
| Drive | 27.3k → 14.4k → 14.4k | – | 8,036 → 5,698 → 5,698 | – |
| Docs home | 10.3k → 9,552 → 10.3k | – | 31.4k → 28.6k → 28.6k | – |
| Docs editor | – | – | 4,045 → 1,783 → 1,783 | 2,891 → 1,098 → 1,078 |
| Sheets home | – | – | 31.1k → 28.5k → 33.3k | – |
| Sheets (big sheet) | – | – | 1,465 → 1,425 → 1,425 | 3,582 → 3,502 → 3,502 |
| Chat | – | – | 1,526 → 1,322 → 1,322 | 59 → 34 → 34 |
| Home | – | – | 2,232 → 1,602 → 1,602 | – |
| Mail | – → 2,803 → 2,803 | – → 2,896 → 917 | – → 3,513 → 2,380 | – → 26 → 26 |

**Timing** (timing pass, production build, ms)

| App | Cold ready | Warm ready | Cold TBT | Warm TBT | Idle TBT / min |
|---|---|---|---|---|---|
| Calendar | 12.5k → 11.5k → 8,945 | 3,242 → 2,979 → 1,663 | 5,255 → 5,267 → 1,680 | 5,090 → 5,688 → 1,579 | 21.9k → 15.1k → 453 |
| Contacts | 1,174 → 1,237 → 1,130 | 1,159 → 806 → 751 | 61 → 49 → 38 | 838 → 579 → 513 | 3,892 → 2,886 → 2,662 |
| Tasks | 11.7k → 9,072 → 9,172 | 678 → 698 → 668 | 86 → 49 → 48 | 60 → 46 → 85 | 153 → 152 → 0 |
| Notes | 426 → 439 → 356 | 333 → 312 → 311 | 7,561 → 673 → 664 | 3,133 → 2,188 → 1,302 | 0 → 0 → 0 |
| Drive | 5,931 → 5,274 → 5,600 | 1,293 → 1,214 → 1,186 | 226 → 130 → 151 | 278 → 532 → 494 | 0 → 0 → 98 |
| Docs home | 5,952 → 5,411 → 5,240 | 1,323 → 1,334 → 1,232 | 266 → 152 → 89 | 154 → 80 → 55 | 240 → 8 → 0 |
| Docs editor | 4,022 → 4,071 → 3,841 | 3,638 → 3,436 → 2,927 | 2,764 → 2,811 → 2,716 | 2,435 → 2,224 → 1,892 | 0 → 0 → 0 |
| Sheets home | 5,695 → 5,657 → 5,056 | 1,200 → 1,269 → 648 | 90 → 101 → 48 | 47 → 69 → 24 | 138 → 142 → 0 |
| Sheets (big sheet) | 1,821 → 1,931 → 1,147 | 1,368 → 1,804 → 942 | 746 → 793 → 428 | 582 → 779 → 439 | 0 → 205 → 0 |
| Chat | 628 → 843 → 571 | 363 → 476 → 368 | 156 → 270 → 104 | 111 → 192 → 101 | 0 → 0 → 0 |
| Home | 385 → 311 → 264 | 311 → 317 → 308 | 48 → 56 → 16 | 25 → 65 → 1 | 721 → 637 → 41 |
| Mail | – → 1,300 → 1,140 | – → 1,132 → 1,130 | – → 44 → 35 | – → 21 → 14 | – → 0 → 0 |

**API requests per load** (timing pass; duplicates = same method and URL again in the same load)

| App | Cold | Warm | Duplicates cold | Duplicates warm | Idle / min |
|---|---|---|---|---|---|
| Calendar | 54 → 54 → 55 | 24 → 25 → 37 | 36 → 36 → 37 | 9 → 11 → 22 | 39 → 39 → 40 |
| Contacts | 22 → 22 → 22 | 20 → 19 → 19 | 7 → 7 → 7 | 9 → 8 → 8 | 46 → 46 → 46 |
| Tasks | 35 → 30 → 22 | 13 → 13 → 13 | 19 → 15 → 7 | 2 → 2 → 2 | 25 → 25 → 23 |
| Notes | 23 → 23 → 23 | 18 → 18 → 19 | 4 → 4 → 4 | 3 → 3 → 3 | 23 → 23 → 23 |
| Drive | 33 → 33 → 34 | 25 → 25 → 24 | 15 → 15 → 16 | 11 → 12 → 11 | 40 → 40 → 40 |
| Docs home | 27 → 27 → 27 | 20 → 20 → 19 | 8 → 8 → 8 | 5 → 5 → 4 | 39 → 39 → 40 |
| Docs editor | 30 → 30 → 30 | 24 → 26 → 27 | 6 → 6 → 6 | 2 → 4 → 4 | 40 → 40 → 39 |
| Sheets home | 27 → 27 → 27 | 19 → 20 → 18 | 8 → 8 → 8 | 4 → 5 → 4 | 40 → 40 → 40 |
| Sheets (big sheet) | 31 → 31 → 30 | 26 → 26 → 25 | 6 → 6 → 5 | 3 → 3 → 2 | 40 → 40 → 39 |
| Chat | 41 → 37 → 40 | 30 → 30 → 33 | 7 → 9 → 9 | 7 → 9 → 9 | 20 → 20 → 20 |
| Home | 39 → 39 → 45 | 35 → 37 → 41 | 20 → 20 → 26 | 19 → 21 → 25 | 42 → 42 → 35 |
| Mail | – → 28 → 28 | – → 21 → 21 | – → 13 → 13 | – → 9 → 9 | – → 80 → 80 |

#### With #3289 on top: main → main+wave1 → +3289 (Calendar, Contacts, Notes, Tasks)

| App | Sidebar click | Open item | Idle / 20 s | Idle TBT / min |
|---|---|---|---|---|
| Calendar | – | 1,472 → 2,219* → 1,472 | 14.0k → 13.3k → 8,832 | 15.1k → 453 → 536 |
| Contacts | 3,957 → 3,957 → 3,103 | 4,896 → 4,896 → 4,256 | 25.4k → 25.4k → 21.0k | 2,886 → 2,662 → 2,646 |
| Tasks | 5,311 → 5,311 → 5,311 | 128.1k → 12.6k → 13.9k | 20 → 20 → 20 | 152 → 0 → 0 |
| Notes | 3,717 → 3,717 → 3,717 | 5,123 → 5,123 → 5,074 | 20 → 20 → 20 | 0 → 0 → 0 |

\* Calendar "open event" clicks the first event text it finds, which differs between runs. The 2,219 is not reproduced by the +3289 run, so read that step as unstable.

Two odd request numbers in main+wave1 are timing effects, not regressions. In Calendar warm (25 → 37 requests, duplicates 11 → 22), the page is ready 1.3 s sooner, so the background ContactCard sync and the session fetches land inside the window. In Home cold (39 → 45), more file-tree sync pages land in the window. The track-2 repeat should check both again.

### Tooltips (#3269): share of renders from `Tooltip*`, `Popper`, `Presence` (and menus)

Measured on main; main+wave1 is the same within 1 point. Radix `DropdownMenu`/`Menu*` also use `Popper` and `Presence`, so they are listed as their own column. `?` = anonymous components (inline arrow components and library internals without a name).

| Case | Renders | Tooltip* | Popper* | Presence | DropdownMenu/Menu* | `?` |
|---|---:|---:|---:|---:|---:|---:|
| Drive: grid scroll (40 wheel steps) | 301,690 | 10% | 11% | 4% | 20% | 27% |
| Drive: sidebar click | 14,356 | 8% | 12% | 5% | 14% | 32% |
| Docs editor: typing (39 keys) | 42,837 (1,098 / key) | 15% | 13% | 6% | 10% | 35% |
| Idle: Calendar | 14,039 / 20 s | 19% | 12% | 5% | 6% | 34% |
| Idle: Contacts | 25,414 / 20 s | 7% | 6% | 3% | 4% | 30% |
| Idle: Docs home / Sheets home | 28.6k / 20 s | 2% | 11% | 5% | 19% | 31% |
| Idle: Docs editor | 1,783 / 20 s | 15% | 12% | 6% | 10% | 35% |
| Idle: Drive | 5,698 / 20 s | 8% | 8% | 6% | 8% | 35% |
| Idle: Home | 1,602 / 20 s | 6% | 8% | 3% | 8% | 37% |

- Tooltip* + Popper + Presence are still 25% of Drive grid scroll renders (≈75k), 34% of Docs typing (≈370 per key) and 16–36% of idle renders.
- With the row and toolbar `DropdownMenu`s added, the share is about 45% in Drive grid scroll and in Docs typing.
- In Docs and Sheets home idle, menus (19%) are a bigger part than tooltips (2%).

**Scope advice for #3269: widen it.** Mount the per-item Radix machinery lazily for both tooltips and row/toolbar dropdown menus: Drive cards (`DriveItemIconButton` + `DropdownMenu` per card), the Docs and Sheets home rows, the Docs format bar (`FormatBarIconButton`), and the Calendar toolbar. Mount on hover or focus, or share one provider. A tooltips-only fix would reach about half of the reachable share in Drive and Docs home. Separately, 27–37% of renders are anonymous components that this counter cannot name. Giving the hot ones a name would make the next pass sharper.

### Background sync (#3270): idle renders during sync

| View | Idle renders / 20 s: spike → main → main+wave1 (→ +3289) | Idle API req / min | Top idle requests on main (per min) |
|---|---|---:|---|
| Contacts | 29.8k → 25.4k → 25.4k → 21.0k | 46 | `ContactCard/get` 21, push 20, `ContactCard/changes` 2 |
| Calendar | 13.6k → 14.0k → 13.3k → 8.8k | 39–40 | `ContactCard/get` 20 (birthdays), push 19 |
| Docs home | 31.4k → 28.6k → 28.6k | 39–40 | `GET /files/{id}` 20 (offline hydrate), push 19 |
| Sheets home | 31.1k → 28.5k → 33.3k | 40 | `GET /files/{id}` 20, push 20 |
| Drive | 8.0k → 5.7k → 5.7k | 40 | `GET /files/{id}` 20, push 20 |
| Home | 2.2k → 1.6k → 1.6k | 42 → 35 | push 19, `CalendarEvent/get` 12–14 |
| Mail (new) | – → 3.5k → 2.4k | 80 | `Email/query` 21, `Mailbox/get` 20, `Email/changes` 20, push 19 |

**Scope advice for #3270: keep it, and add Mail.**

- Mail's shared fixes and wave 1 leave the sync pattern in place: about 20 paced fetches per minute per background job, and a re-render of the open list after each batch. Idle requests per tab have not moved.
- #3289 cuts the Calendar and Contacts idle renders by a third and a sixth. Most of what remains is the paced batches themselves.
- #3281 already removed Calendar's idle CPU cost (15.1 s → 0.45 s TBT per minute). For Calendar, #3270 is now about renders and requests, not CPU.
- Mail's paced fill (`mail-jmap-source.ts` `runBackground`: first fill, then bodies) is the same pattern at three calls per turn. It belongs in #3270.
- The Docs and Sheets home idle renders are 19% row `DropdownMenu`, so #3269 and #3270 overlap there and should coordinate.

Raw data, tooling and full tables: branch `perf/remeasure-3263`, `REMEASURE.md` and `tools/perf-spike/results/run2/`.

## Follow-up: Mail idle minute on #3295

Not posted on #3295 yet: when measured, its CI was still pending (the review-loop gate was queued, and the CI jobs wait for it). Comment text:

### Mail idle minute: `main` vs #3295

Re-count for #3263, follow-up to the track-4 Mail finding. Setup: the Mail scenario from `tools/perf-spike` (`measure.spec.ts`, timing pass, `SPIKE_ONLY=mail`), with a fresh browser profile per run. It runs against a local test Dovecot built from `docker/dovecot/`, with alice filled by `seed-dev-big-mailbox.php` (5,000 messages, 30 folders). The idle minute is the 60 s after the scenario's interactions, while the background fill is still running.

Builds:

- **main**: `3d71900e`, the base of this PR.
- **#3295**: `f167469c`, this PR's head.

Both builds ran against the same API on `main` and the same mailbox. The runs alternated between the two builds, 3 per build.

The numbers are relative: one 4-vCPU cloud container, not device timings. Requests count what reached the server.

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

- **Mail's own idle traffic drops from 60 to 20 requests per minute.**
  - `Mailbox/get` (20 → 0) is gone.
  - `Email/changes` and `Email/query` halve from 20 to 10 each.
  - Together with the push stream (19, unchanged), one idle Mail tab goes from 79 to 38 per minute. It was above the 60-per-minute line and is now under it. This matches the PR's expectation of about 20 plus push.
- **Cold load:** 27 → 25 API requests. Warm load is unchanged at 20.
- **Timing:** cold ready and idle TBT are within noise. One #3295 run had a 56 ms idle TBT; the other two had 0.

Raw data: branch `perf/remeasure-3263`, `tools/perf-spike/results/run3-mail-3295/`.
