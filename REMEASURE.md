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

## Follow-up: re-measure after perf wave 1 landed (main `205c2b97`)

Fresh measurement on `main` at `205c2b97`, which includes #3330 (13 track-4 PRs) and #3297. Two harnesses, both on production builds:

1. The spike harness (`tools/perf-spike/`, the same seed as the 2026-12-29 runs), compared with the spike (`7ddc7460`) and the 2026-12-29 re-measure (`82a2a368`).
2. The repo's Lighthouse harness (`tools/perf/run.sh`: Lighthouse 13.9.1, mobile preset, median of 5, perf seed). It ran here on the 2026-12-29 baseline commit (`65b089cb`, the head of Perf budget run 52587363210) and on `main`, one after the other on the same machine. CI's own numbers are listed next to them.

**Read this first:**

- Everything here is relative: one 4-vCPU cloud container, not device timings.
- Lighthouse ran on the Chromium installed in this container (`PERF_CHROME`, Chrome for Testing 159). The repo's pinned Playwright browser is not installed here. Compare the local columns with each other, and CI with CI.
- Two of my local Lighthouse runs were thrown away and repeated. A preview left over from an earlier step held the port, so those runs served the wrong build. The repeats were checked: the right build was served each time, and JS on the wire matches CI.
- Track 2 on this `main`: #3242 and #3251 have landed; #3243 has not.

### Headline

- **Requests per person per idle minute: unchanged.** 20–46 for one open tab; Mail is 79.
  - The push stream still reconnects about 20 times a minute in every app.
  - Each background fill still sends about 20 requests a minute: contacts in Calendar and Contacts, file hydrate in Drive, Docs and Sheets, events in Home, the fill in Mail.
  - Wave 1 removed the re-renders those batches caused, not the requests.
  - #3295, which brings Mail from 79 to 38, is not merged yet.
- **Renders: large drops.**
  - Idle renders: Calendar −93%, Contacts −56%, Home −85%; Drive and Sheets home are now 0.
  - Tasks open −92%, Calendar open −95%, Docs typing −34% on top of the earlier −62%.
- **Timing:**
  - Calendar: cold ready 11.5 → 3.3 s, cold TBT 5.3 → 0.4 s, idle TBT 15.1 s → 56 ms per minute.
  - Tasks: cold ready 9.1 → 1.1 s.
  - Notes: cold TBT 673 → 216 ms.
  - Contacts: warm TBT 579 → 33 ms.
- **Lighthouse: the underlying metrics improved, the scores barely did.**
  - Locally, from baseline to `main`: Home TBT 7.5 → 3.3 s, Calendar TBT 9.2 → 2.0 s, Notes TBT 10.4 → 1.7 s, Tasks LCP 19.9 → 5.1 s, Contacts LCP 10.1 → 4.8 s.
  - The entry chunk is 656 → 499 KB gzip, and every page ships 80–130 KiB less JS.
  - Scores move 0 to +8 points (+17 for Contacts). On mobile, Lighthouse gives no points for TBT above about 1.2 s or LCP above about 8 s. So these gains only start to count once a page is under about 600 ms TBT and 4 s LCP.
- **Only Sign-in is at 80** (CI 80, local 79). Every app page is still under 80. Sheets is closest (65–69, gap 11–15), then Docs in CI (60).

### 1. Lighthouse: score and gap to 80, side by side

| Page | CI baseline 12-29 (run 52587363210) | CI #3330 head (run 52750249592) | Local baseline `65b089cb` | Local `main` `205c2b97` | Local Δ | Gap to 80 (CI #3330 / local `main`) |
|---|---:|---:|---:|---:|---:|---:|
| Sign-in | 72 | **80** | 71 | 79 | +8 | 0 / 1 |
| Sheets | 69 | 65 | 68 | 69 | +1 | 15 / 11 |
| Docs editor | 63 | 60 | 30 | 31 | +1 | 20 / 49 |
| Contacts | 43 | 45 | 18 | 35 | +17 | 35 / 45 |
| Drive | 43 | 38 | 38 | 39 | +1 | 42 / 41 |
| Mail | 36 | 31 | 33 | 40 | +7 | 49 / 40 |
| Tasks | 33 | 35 | 32 | 34 | +2 | 45 / 46 |
| Notes | 31 | 32 | 28 | 35 | +7 | 48 / 45 |
| Chat channel | 29 | 30 | 28 | 30 | +2 | 50 / 50 |
| Home | 28 | 29 | 29 | 28 | −1 | 51 / 52 |
| Calendar week | 25 | 26 | 25 | 31 | +6 | 54 / 49 |
| Meeting page | 21 | 30 | 22 | 28 | +6 | 50 / 52 |

Cross-check against CI:

- **The local baseline matches CI's baseline within 5 points on 10 of 12 pages.** The two outliers are environment effects that show up in both local runs:
  - Docs: CI sometimes gets a 1.2 s LCP; here it is 14–15 s in every run, and CI's #3330 run also had a run at 29.
  - Contacts: a CLS of 0.486 here; 0 in CI.
- **Local Δ and CI Δ agree within ±5 points on 8 of 12 pages, and neither shows a clear regression.** Where they differ:
  - Contacts: +17 locally, +2 in CI. The local baseline was low because of the CLS above.
  - Mail: +7 locally, −5 in CI. Mail is the noisiest page (28–44 in CI, 32–46 here).
  - Notes: +7 locally, +1 in CI.
  - Drive: +1 locally, −5 in CI (36–50 in CI).
  - Read single-digit moves as noise.

### 2. Pages under 80: where the points go (local `main`, median of 5)

Points lost per metric, recomputed with Lighthouse's mobile scoring curves and weights (FCP 10, SI 10, LCP 25, TBT 30, CLS 25). They add up to the reported score within a point or two.

| Page | Score | LCP | TBT | CLS | FCP | JS on the wire | Biggest remaining cost |
|---|---:|---|---|---|---|---:|---|
| Sheets | 69 | 1.1 s (−0) | 2.3 s (−28) | 0 | 1.1 s (−0) | 1293 KiB | **TBT**: the only real cost. Getting it under about 400 ms closes the gap. |
| Mail | 40 | 11.6 s (−25) | 775 ms (−19) | 0.168 (−7) | 4.6 s (−9) | 922 KiB | **LCP** (the list waits on the fill), then TBT |
| Drive | 39 | 9.4 s (−25) | 1.2 s (−24) | 0 | 4.8 s (−9) | 759 KiB | **LCP** (the first file-tree sync) ≈ **TBT** |
| Contacts | 35 | 4.8 s (−17) | 618 ms (−15) | 0.486 (−21) | 4.8 s (−9) | 694 KiB | **CLS** here (0 in CI), then LCP and TBT |
| Notes | 35 | 38.3 s (−25) | 1.7 s (−27) | 0.058 (−1) | 5.0 s (−9) | 1013 KiB | **TBT** ≈ **LCP**. LCP is 38 s here and in CI: the LCP element arrives very late. |
| Tasks | 34 | 5.1 s (−18) | 1.4 s (−25) | 0.173 (−8) | 5.0 s (−9) | 1096 KiB | **TBT**, then LCP. Still 1.1 MB of JS: the editor in the route chunk. |
| Calendar week | 31 | 11.5 s (−25) | 2.0 s (−28) | 0 | 6.0 s (−10) | 926 KiB | **TBT** ≈ **LCP**. LCP swings 11–94 s here and is 119 s in CI. |
| Docs editor | 31 | 15.3 s (−25) | 2.6 s (−29) | 0.027 | 4.9 s (−9) | 1104 KiB | **TBT** (CI: 4.7 s), then LCP |
| Chat channel | 30 | 12.9 s (−25) | 1.8 s (−27) | 0.049 | 7.3 s (−10) | 1098 KiB | **TBT** ≈ **LCP**; FCP 7.3 s is the slowest of all pages |
| Home | 28 | 7.1 s (−24) | 3.3 s (−29) | 0.195 (−9) | 4.0 s (−8) | 537 KiB | **TBT** (3.3 s here, 4.1 s in CI), then LCP and CLS |
| Meeting page | 28 | 12.3 s (−25) | 852 ms (−20) | 0.223 (−11) | 7.1 s (−10) | 1098 KiB | **LCP**, then TBT and CLS |
| Sign-in | 79 | 3.8 s (−11) | 109 ms (−1) | 0 | 3.8 s (−7) | 495 KiB | at target in CI; locally 1 point short on LCP / FCP |

**The pattern:** on 10 of the 11 app pages, LCP and TBT each cost close to their full weight (−25 and −24 to −29). Both have to come down before the score moves. TBT is the common lever: it is the biggest or joint-biggest cost on 8 pages. The heaviest pages still ship more than 1 MB of JS on the wire: Sheets, Docs, Chat, Meet, Tasks and Notes.

### 3. Spike harness: spike → `main` 12-29 → `main` now

**Renders** (render pass; sidebar = two clicks; open = mean of the two opens; typing = per key, Sheets = one 5-key cell edit)

| App | Sidebar click | Open item | Idle / 20 s | Typing |
|---|---|---|---|---|
| Calendar | – | 1,504 → 1,472 → 73 | 13.6k → 14.0k → 966 | – |
| Contacts | 5,044 → 3,957 → 2,272 | 5,756 → 4,896 → 2,554 | 29.8k → 25.4k → 11.1k | – |
| Tasks | 6,025 → 5,311 → 3,789 | 129.7k → 128.1k → 10.9k | 20 → 20 → 10 | – |
| Notes | 4,178 → 3,717 → 2,773 | 5,975 → 5,123 → 4,092 | 20 → 20 → 10 | 69 → 62 → 44 |
| Drive | 27.3k → 14.4k → 11.8k | – | 8,036 → 5,698 → 0 | – |
| Docs home | 10.3k → 9,552 → 9,022 | – | 31.4k → 28.6k → 18.5k | – |
| Docs editor | – | – | 4,045 → 1,783 → 1,267 | 2,891 → 1,098 → 726 |
| Sheets home | – | – | 31.1k → 28.5k → 0 | – |
| Sheets (big sheet) | – | – | 1,465 → 1,425 → 1,126 | 3,582 → 3,502 → 2,778 |
| Chat | – | – | 1,526 → 1,322 → 1,028 | 59 → 34 → 26 |
| Home | – | – | 2,232 → 1,602 → 237 | – |
| Mail | – → 2,803 → 2,027 | – → 2,896 → 684 | – → 3,513 → 3,342 | – → 26 → 52 |

**Timing** (timing pass, production build, ms)

| App | Cold ready | Warm ready | Cold TBT | Warm TBT | Idle TBT / min |
|---|---|---|---|---|---|
| Calendar | 12.5k → 11.5k → 3,324 | 3,242 → 2,979 → 2,428 | 5,255 → 5,267 → 380 | 5,090 → 5,688 → 2,072 | 21.9k → 15.1k → 56 |
| Contacts | 1,174 → 1,237 → 1,083 | 1,159 → 806 → 671 | 61 → 49 → 34 | 838 → 579 → 33 | 3,892 → 2,886 → 13 |
| Tasks | 11.7k → 9,072 → 1,082 | 678 → 698 → 676 | 86 → 49 → 98 | 60 → 46 → 86 | 153 → 152 → 0 |
| Notes | 426 → 439 → 480 | 333 → 312 → 396 | 7,561 → 673 → 216 | 3,133 → 2,188 → 209 | 0 → 0 → 0 |
| Drive | 5,931 → 5,274 → 5,624 | 1,293 → 1,214 → 1,599 | 226 → 130 → 152 | 278 → 532 → 492 | 0 → 0 → 0 |
| Docs home | 5,952 → 5,411 → 5,272 | 1,323 → 1,334 → 1,208 | 266 → 152 → 94 | 154 → 80 → 103 | 240 → 8 → 5 |
| Docs editor | 4,022 → 4,071 → 3,007 | 3,638 → 3,436 → 2,431 | 2,764 → 2,811 → 1,829 | 2,435 → 2,224 → 1,213 | 0 → 0 → 0 |
| Sheets home | 5,695 → 5,657 → 5,275 | 1,200 → 1,269 → 1,211 | 90 → 101 → 114 | 47 → 69 → 65 | 138 → 142 → 0 |
| Sheets (big sheet) | 1,821 → 1,931 → 1,950 | 1,368 → 1,804 → 1,756 | 746 → 793 → 788 | 582 → 779 → 786 | 0 → 205 → 0 |
| Chat | 628 → 843 → 951 | 363 → 476 → 422 | 156 → 270 → 233 | 111 → 192 → 64 | 0 → 0 → 0 |
| Home | 385 → 311 → 362 | 311 → 317 → 310 | 48 → 56 → 79 | 25 → 65 → 2 | 721 → 637 → 34 |
| Mail | – → 1,300 → 1,852 | – → 1,132 → 1,121 | – → 44 → 131 | – → 21 → 22 | – → 0 → 3 |

**API requests per load** (timing pass; repeats = the same request group, endpoint plus JMAP methods, again in the same load, push stream excluded)

| App | Cold | Warm | Repeats cold | Repeats warm | Idle / min |
|---|---|---|---|---|---|
| Calendar | 54 → 54 → 38 | 24 → 25 → 34 | 25 → 26 → 16 | 5 → 7 → 12 | 39 → 39 → 45 |
| Contacts | 22 → 22 → 21 | 20 → 19 → 20 | 5 → 5 → 5 | 5 → 4 → 6 | 46 → 46 → 46 |
| Tasks | 35 → 30 → 19 | 13 → 13 → 14 | 14 → 11 → 3 | 1 → 1 → 3 | 25 → 25 → 22 |
| Notes | 23 → 23 → 24 | 18 → 18 → 20 | 6 → 6 → 8 | 4 → 4 → 7 | 23 → 23 → 23 |
| Drive | 33 → 33 → 28 | 25 → 25 → 21 | 13 → 13 → 9 | 10 → 11 → 7 | 40 → 40 → 39 |
| Docs home | 27 → 27 → 23 | 20 → 20 → 17 | 5 → 5 → 4 | 4 → 4 → 3 | 39 → 39 → 39 |
| Docs editor | 30 → 30 → 32 | 24 → 26 → 27 | 8 → 9 → 11 | 5 → 7 → 8 | 40 → 40 → 42 |
| Sheets home | 27 → 27 → 23 | 19 → 20 → 18 | 5 → 5 → 4 | 3 → 4 → 4 | 40 → 40 → 40 |
| Sheets (big sheet) | 31 → 31 → 32 | 26 → 26 → 26 | 9 → 9 → 11 | 6 → 6 → 7 | 40 → 40 → 39 |
| Chat | 41 → 37 → 24 | 30 → 30 → 25 | 8 → 8 → 5 | 8 → 8 → 8 | 20 → 20 → 20 |
| Home | 39 → 39 → 44 | 35 → 37 → 36 | 18 → 18 → 22 | 17 → 17 → 19 | 42 → 42 → 40 |
| Mail | – → 28 → 26 | – → 21 → 21 | – → 10 → 10 | – → 6 → 7 | – → 80 → 79 |

Notes on the spike tables:

- **The repeat counts changed method.** "Repeats" now counts the same request group (endpoint plus JMAP methods) again within one load, without the push stream. The earlier tables counted the same method + URL, and since the move to JMAP every call is `POST /jmap`, which would inflate those numbers.
  - Per group, repeats are flat or down: Calendar cold 26 → 16, Tasks 11 → 3, Drive 13 → 9.
  - Still repeated on a cold load: `Note/query+Note/get` 5× in Notes, `GET /jmap/session` 4× in Notes, Home 22 repeats.
- **Calendar warm requests (25 → 34) and idle requests (39 → 45)** go up because the view is ready sooner. More background sync lands inside the measuring window; it is not new traffic per minute of work.
- **Mail compose typing went from 26 to 52 renders per key.** The mail list rows re-render during the typing step, probably because the background fill lands while typing. This is one run, so it is a lead to check, not a confirmed regression.
- **Idle requests per person-minute on `main` now (timing pass, 60 s, one tab):**
  - Settings and Chat 19–20 (push only).
  - Notes and Tasks 22–23.
  - Drive, Docs and Sheets 39–42 (push + `GET /files/{id}` hydrate 20).
  - Home 40 (push + `CalendarEvent/get` 14).
  - Calendar 45 and Contacts 46 (push + `ContactCard/get` 20).
  - Mail 79 (push + three fill calls, 20 each).

Raw data and scripts: branch `perf/remeasure-3263`, `tools/perf-spike/results/run4-wave1-landed/` (spike JSON, Lighthouse runs per variant, CI tables, `lighthouse-costs.md`, `summary.md`).

## Follow-up: Mail idle minute on main after #3295 merged

Posted on #3295. Comment text:

> **Mail lead: the total is 41 per minute, just above the 40 target.** Mail's own traffic is 22 per minute and the push stream is 19. The extra point is `Mailbox/get` at 8 per minute. On an earlier head of this PR it measured 0. See the note below the table.

### Mail idle minute: v0.1.139 vs `main` with #3295

Count for #3263 / #2780, after #3295 merged.

**Setup:**

- The Mail scenario from `tools/perf-spike` (`measure.spec.ts`, timing pass, `SPIKE_ONLY=mail`), with a fresh browser profile per run.
- A local test Dovecot built from `docker/dovecot/`, with alice reset and filled by `seed-dev-big-mailbox.php` (5,000 messages, 30 folders), the same seed as the earlier count.
- The idle minute is the 60 s after the scenario's interactions.

**Builds** (both production builds):

- **v0.1.139**: tag `v0.1.139`, `8541ebbd`.
- **main**: `3bbbfc84`, which includes #3295 and #3342.

Both builds ran against the same API on `main` and the same mailbox. The runs alternated between the two builds, 3 per build.

The numbers are relative: one 4-vCPU cloud container, not device timings. Requests count what reached the server.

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

- **v0.1.139: 79 per minute in a settled state.** The first v0.1.139 run (177) was the first load after the mailbox was re-seeded: `GET /jmap/session` ran 17 times and `Email/get` 30 times while the new mailbox was first read. Runs 2 and 3 give 79, the same as the earlier `main` count on this PR (79). A separate probe showed every idle request on both builds returned 200, with no JMAP `error` responses.
- **main: 41 per minute (41 / 41 / 41).** This is a drop of 38 from settled v0.1.139.
  - `Email/changes` and the `Email/query+Email/get+Email/query` fill each drop from 20 to 5.
  - `Email/query+Email/get` is new at 3 per minute.
  - `Mailbox/get` is at 8 per minute. On an earlier head of this PR (`f167469c`, same setup; the final head is `1c7ca457`) it was 0, and the total was 38. Something else on `main` since then brings it back. One candidate is #3342 (fallback poll backoff), but this count doesn't isolate it.
  - The push stream reconnects 19 times a minute on both builds and is unchanged.
- **Cold load:** 27 → 24 API requests. Warm load is unchanged at 21.
- **Timing:** cold ready and idle TBT are within noise.

Raw data: branch `perf/remeasure-3263`, `tools/perf-spike/results/run5-mail-main-3295/`.
