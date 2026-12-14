# Performance baseline — 2026-12-10

Baseline for Epic [#2780](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2780), measured on `main` at `6cb4aa829` (v0.1.133). The budget in [spec.md](./spec.md) is built on these numbers. They come from one Mac, so they set targets and the order of the hot spots; the CI ratchets are seeded from CI runs (see the spec).

## How it was measured

- **Build:** `vite build` in `packages/apps` with `VITE_WGW_USE_LIVE_API=1` and `VITE_WGW_API_BASE_URL=/api/v1`, served by `vite preview`. Never the dev server.
- **Server:** own stack on free local ports: MariaDB 11 (Docker), php-fpm (6 workers) and Apache for the API, `wgw:dev-install` users and seed.
- **Compression:** `vite preview` gzips by itself, but installs do not run it. The Lighthouse runs go through an Apache front with `mod_deflate` and the same content types as Debian's stock `deflate.conf` (what the Docker image enables), proxying the app to `vite preview` and `/api` to the API. Config: [harness/gzip-front.httpd.conf](./harness/gzip-front.httpd.conf). Numbers for a host without compression (an Apache front that drops `Accept-Encoding`) are under [Without compression](#without-compression).
- **Data:** [harness/seed.mjs](./harness/seed.mjs): 40 Drive files in 4 folders, 12 small Markdown files, a ~2,500-word Doc (12 sections, lists, 3 tables), a 400 × 10 sheet with two formula columns, 150 messages in the Team channel from `admin` and `member`, plus one meeting created in the UI.
- **Lighthouse:** npm `lighthouse` 13.8.0 through its Node API with puppeteer-core, Chrome 158 headless. Mobile preset with default simulated throttling (150 ms RTT, 1.6 Mbps, CPU 4x). Each run: fresh profile → sign in through the form → unregister the service worker, clear Cache Storage and the HTTP cache → Lighthouse with `disableStorageReset` (the session in localStorage stays). Sign-in itself runs signed out. Runner: [harness/lh-run.mjs](./harness/lh-run.mjs); medians: [harness/lh-median.mjs](./harness/lh-median.mjs).
- **Runs:** 5 per page, interleaved by round (all pages once, then again), median reported, min–max in brackets.
- **Host:** Mac with an Apple M5 Pro (15 cores, 24 GB). Another session ran headless Chromium suites at the same time: the 1-minute load average was 7–17 during the Lighthouse runs. Lighthouse scales observed main-thread time by the 4x CPU factor, so host load inflates TBT most (see [Spread](#spread)); score, FCP and LCP barely moved.
- **Bundle sizes:** [harness/bundle-sizes.mjs](./harness/bundle-sizes.mjs) over `dist/assets`: gzip level 9, brotli quality 11; a route's cost is its chunk's static import closure minus the entry's closure.
- **Idle main thread:** [harness/idle-trace.mjs](./harness/idle-trace.mjs): mobile viewport, CPU 4x via CDP, sign in, open the screen, wait for network idle + 10 s, then a 15 s DevTools timeline trace with no input. The baseline runs below did not wait for the offline first sync on Docs and Drive (see the correction there); the script now does: on those two it waits until the sync has drained, reloads, then settles (`FIRST_SYNC=1` traces during the sync instead). Self time per event on the page's main thread, grouped like the DevTools Summary.
- **Attribution:** a second build with `--sourcemap`, CPU profiles at 4x ([harness/cpu-profile.mjs](./harness/cpu-profile.mjs)), `source-map-explorer` on the entry chunk, and [harness/idle-probe.mjs](./harness/idle-probe.mjs) (running CSS animations, `DOMParser` and IndexedDB calls on a settled screen, with source-mapped call sites).

Pages and URLs: sign-in `/login`; Home `/overview`; Contacts list `/contacts/all`; Calendar week `/calendar/week/2026-12-10`; Drive list `/drive`; Docs `/docs?file=users/admin/Quarterly plan.md`; Sheets `/sheets?file=users/admin/Sales 2026.ycsv`; Chat `/meet/channels/<Team channel>`; Meet meeting page `/meet/meetings/<id>` (the page a meeting link opens, before joining the call).

**Mail list is not measured:** Mail is unshipped and `/mail` redirects to Home. Contacts list is measured in its place as the other big list.

## Lighthouse, mobile (median of 5)

| Page | Score | FCP | LCP | TBT | CLS | Speed Index |
|---|---|---|---|---|---|---|
| Sign-in `/login` | 75 (75–75) | 4.3 s | 4.3 s (4.3–4.3) | 46 ms (12–53) | 0.000 | 4.3 s |
| Home `/overview` | 66 (61–66) | 4.4 s | 6.6 s (6.4–6.7) | 52 ms (38–72) | 0.043 | 4.4 s |
| Contacts list `/contacts/all` | 48 (40–49) | 4.9 s | 4.9 s (4.8–5.1) | 84 ms (38–333) | 0.486 | 4.9 s |
| Calendar week `/calendar/week/…` | 56 (51–60) | 6.0 s | 6.0 s (5.9–8.3) | 241 ms (208–482) | 0.000 | 6.0 s |
| Drive list `/drive` | 63 (59–63) | 4.8 s | 8.1 s (8.1–8.4) | 87 ms (40–216) | 0.004 | 4.8 s |
| Docs editor (medium doc) | 55 (52–56) | 4.7 s | 11.0 s (10.8–11.1) | 338 ms (331–444) | 0.004 | 4.8 s |
| Sheets (400 × 10) | 92 (89–94) | 1.2 s | 1.2 s (1.1–1.2) | 272 ms (232–344) | 0.000 | 4.4 s |
| Chat channel (150 messages) | 30 (30–31) | 7.2 s | 13.9 s (13.3–14.1) | 1921 ms (1679–1995) | 0.064 | 7.2 s |
| Meet meeting page | 43 (42–48) | 7.2 s | 10.3 s (9.8–10.5) | 143 ms (132–190) | 0.266 | 7.2 s |

| Page | JS requests | Shell JS wire / parsed (KiB) | All JS wire / parsed (KiB) | Main thread | Script eval | Style + layout |
|---|---|---|---|---|---|---|
| Sign-in `/login` | 4 | 614 / 1,956 | 619 / 1,964 | 406 ms | 154 ms | 24 ms |
| Home `/overview` | 4 | 614 / 1,956 | 619 / 1,964 | 1,219 ms | 670 ms | 143 ms |
| Contacts list `/contacts/all` | 28 | 614 / 1,956 | 745 / 2,309 | 1,747 ms | 929 ms | 305 ms |
| Calendar week `/calendar/week/…` | 34 | 614 / 1,956 | 953 / 3,194 | 4,106 ms | 2,665 ms | 393 ms |
| Drive list `/drive` | 37 | 614 / 1,956 | 752 / 2,285 | 1,290 ms | 659 ms | 208 ms |
| Docs editor (medium doc) | 51 | 614 / 1,956 | 1,079 / 3,243 | 2,024 ms | 1,003 ms | 529 ms |
| Sheets (400 × 10) | 48 | 614 / 1,956 | 1,264 / 4,036 | 1,576 ms | 843 ms | 193 ms |
| Chat channel (150 messages) | 48 | 614 / 1,956 | 1,176 / 3,580 | 6,537 ms | 4,339 ms | 730 ms |
| Meet meeting page | 48 | 614 / 1,956 | 1,176 / 3,580 | 3,076 ms | 1,677 ms | 409 ms |

- *Shell JS* is `index-*.js` + `theme-boot.js`; *All JS* is every script the page loaded. *Wire* is bytes transferred (gzip), *parsed* is the decoded size the browser parses.
- Main thread, script evaluation and style + layout are Lighthouse's simulated (4x CPU) main-thread breakdown.
- The lab proxy for INP is TBT; idle and interaction cost are below.

### Sheets: simulated LCP is not credible

Lighthouse's simulation puts Sheets' FCP and LCP at 1.1–1.2 s, but no page can paint before the 614 KiB entry chunk arrives (about 3 s on the simulated link), and Sheets' Speed Index is 4.4 s. Applied (DevTools) throttling as a cross-check:

| Page | Runs | Score | FCP | LCP | TBT | Speed Index |
|---|---|---|---|---|---|---|
| home | 3 | 62 | 6.1 s | 6.2 s | 59 ms | 6.3 s |
| docs | 3 | 40 | 13.6 s | 13.6 s | 608 ms | 13.8 s |
| sheets | 3 | 52 | 13.7 s | 13.7 s | 224 ms | 9.3 s |

Applied throttling puts Sheets' LCP at 13.7 s, in line with Docs (13.6 s), so the simulated 1.2 s is wrong; Home agrees within 0.4 s with either method. Applied throttling is slower overall because it delays every request instead of modelling the critical path.

The Sheets row in the Lighthouse budget leaves out both LCP and the performance score (the simulated 92 rests on the same impossible paint; applied throttling gives 52) and uses Speed Index, TBT, CLS and JS on the wire, until the simulated LCP agrees with applied throttling.

### Spread

Spread per page over the 5 runs: largest deviation of a single run from the median.

| Page | Score (points) | LCP | TBT | CLS |
|---|---|---|---|---|
| login | 0 | 19 ms (0%) | 34 ms (75%) | 0.000 |
| home | 5 | 238 ms (4%) | 20 ms (38%) | 0.097 |
| contacts | 8 | 149 ms (3%) | 249 ms (296%) | 0.000 |
| calendar | 5 | 2376 ms (40%) | 241 ms (100%) | 0.000 |
| drive | 4 | 286 ms (4%) | 129 ms (148%) | 0.000 |
| docs | 3 | 203 ms (2%) | 106 ms (32%) | 0.015 |
| sheets | 3 | 149 ms (12%) | 72 ms (26%) | 0.000 |
| chat | 1 | 585 ms (4%) | 242 ms (13%) | 0.000 |
| meet | 5 | 479 ms (5%) | 46 ms (33%) | 0.084 |

### Without compression

Same build behind an Apache front that drops `Accept-Encoding`, so every file goes out uncompressed (a host without `mod_deflate`), median of 3:

| Page | Runs | Score | FCP | LCP | TBT | Speed Index |
|---|---|---|---|---|---|---|
| login | 3 | 55 | 13.0 s | 13.0 s | 51 ms | 13.0 s |
| home | 3 | 55 | 13.1 s | 15.3 s | 61 ms | 13.1 s |

Behind the gzip front (from the main table):

| Page | Runs | Score | FCP | LCP | TBT | Speed Index |
|---|---|---|---|---|---|---|
| login | 5 | 75 | 4.3 s | 4.3 s | 46 ms | 4.3 s |
| home | 5 | 66 | 4.4 s | 6.6 s | 52 ms | 4.4 s |

## JS bundle (build output)

| Key | Chunks | Raw KiB | gzip KiB | brotli KiB |
|---|---|---|---|---|
| `entry` (index-CjL96FvF.js) | 1 | 1,956 | 612 | 505 |
| `route:calendar` | 30 | 1,230 | 321 | 199 |
| `route:contacts` | 24 | 345 | 116 | 103 |
| `route:docs` | 47 | 1,279 | 441 | 377 |
| `route:sheets` | 43 | 1,825 | 626 | 536 |
| `route:drive` | 33 | 321 | 120 | 107 |
| `route:notes` | 35 | 1,159 | 395 | 336 |
| `route:tasks` | 46 | 1,543 | 519 | 434 |
| `route:meet` | 44 | 1,616 | 538 | 450 |
| `route:settings` | 1 | 3 | 1 | 1 |
| `route:admin` | 10 | 109 | 33 | 29 |
| `total` (all JS in `dist/assets`) | 111 | 8,859 | 2,769 | 2,256 |

Largest chunks:

| Chunk | Raw KiB | gzip KiB | brotli KiB |
|---|---|---|---|
| `index.js` | 1,956 | 612 | 505 |
| `calendar-app.js` | 924 | 216 | 105 |
| `exceljs.min.js` | 915 | 263 | 212 |
| `text-editor-extensions.js` | 695 | 232 | 192 |
| `xlsx.js` | 488 | 159 | 132 |
| `interop.worker.js` | 363 | 120 | 104 |
| `register.js` | 319 | 104 | 90 |
| `sheets-app.js` | 314 | 112 | 95 |
| `docx-to-markdown.js` | 305 | 98 | 83 |
| `wegotworkspace-meet-live-route.js` | 292 | 92 | 80 |
| `worker.js` | 247 | 78 | 68 |
| `sidebar-user-avatar.js` | 246 | 78 | 56 |
| `docs-docx-writer.js` | 201 | 58 | 49 |
| `tasks-app.js` | 151 | 50 | 44 |
| `notes-app.js` | 138 | 46 | 40 |

Notes:

- The entry chunk is one file: the shell, Home, sign-in and everything they import statically. Every page loads all of it before anything renders.
- `route:sheets` includes the text editor (`text-editor-extensions`, 695 KiB raw), statically imported through Sheets' comments. `exceljs`, `xlsx` and the import worker load only on import/export.
- `calendar-app` is 924 KiB raw but 105 KiB brotli: about 549 KiB of it is CSS in string literals. The calendar web components each `@import "tailwindcss"` into their `?inline` CSS, so Tailwind's base and theme ship once per component.

## Idle main thread (CPU 4x, median of 3)

> **Correction (2026-12-11):** the Docs and Drive rows below were measured during the **first offline sync** of a fresh browser profile, not at rest. Opening Docs or Drive on a fresh profile downloads every Doc in the tree for offline use (54 in this seed), paced at one request per 3 s (`background-sync-pacer.ts`), so the sync takes about 3 minutes; the 10 s and 60 s settles both fell inside it. Home, Chat, Calendar and the meeting page do not start it. After the sync drains (200 s on the page, then reload), the same screens measure **Docs 4.2 ms/s** and **Drive 1.2 ms/s**, with no `DOMParser` calls and no IndexedDB opens in 15 s. Those two are **single runs**, not medians of 3; the idle check (#2783) re-measures them with 3 runs before using them as a baseline. The first-sync numbers stay below because they show what a new device goes through; see [Hot spots](#hot-spots) and #2789.

| Screen | Runs | Busy ms/s | Scripting | Style + layout | Paint | Other | Tasks/s | Layouts/s | Forced layouts/s | Style recalcs/s | Long tasks (15 s) | Host load |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| home | 3 | **1.4** | 0.9 | 0.0 | 0.0 | 0.5 | 7 | 0.0 | 0.0 | 0.0 | 0 | 6–8 |
| chat | 3 | **6.3** | 2.7 | 0.0 | 0.4 | 3.3 | 48 | 0.0 | 0.0 | 0.0 | 0 | 6–7 |
| docs (first sync) | 3 | **19.9** | 13.3 | 0.7 | 0.9 | 5.0 | 76 | 0.1 | 0.1 | 0.1 | 0 | 5–6 |
| calendar | 3 | **22.5** | 16.3 | 2.3 | 0.3 | 3.7 | 147 | 0.8 | 0.8 | 0.8 | 0 | 5–5 |
| drive (first sync) | 3 | **87.6** | 52.7 | 14.7 | 7.4 | 12.9 | 287 | 1.3 | 0.7 | 8.3 | 4 | 4–6 |
| meet | 3 | **7.4** | 3.0 | 0.0 | 0.5 | 4.0 | 48 | 0.0 | 0.0 | 0.0 | 0 | 4–6 |

- Medians of 3 runs; *Host load* is the 1-minute load average before each run. One Meet run was an outlier (64 ms/s; the other two 7.4 and 5.9) and the median ignores it.
- **10 s settle is not enough on a fresh profile.** Drive re-measured after a 60 s settle (3 runs) gave 66.7 ms/s, 347 tasks/s, 8.3 style recalcs/s. That was read as steady state, but the offline first sync was still running (see the correction above). The idle check measures after the first sync has drained.
- **What keeps each screen busy** (probe of the source-mapped build: running CSS animations, and `DOMParser` and IndexedDB calls in 15 s):
  - Drive, during the first sync: 53 running `spin` animations on the offline "downloading" icon of every row still in the queue, 590 Dexie `get` + 30 `put` calls, and 5 first-time Doc downloads from the file-content queue (`syncDriveFileContent` in `drive-content-sync.ts` → `makeDocsOfflineAvailable` → `hydrateDocsCollabForOffline` in `docs-pin-hydrate.ts`, whose no-sidecar branch calls `applyContentSeedToYDoc`). The row spinners track that queue. After each finished download, `useDriveOfflineAvailability` re-checks every row, and for a Doc that opens its y-indexeddb store: 35 `fetchUpdates` in 15 s, growing with every Doc already downloaded (quadratic over the sync).
  - Docs, during the first sync: one first-time Doc download every ~3 s, a different file each time (`syncDocsBodiesFromTree` in `docs-body-sync.ts` → `makeDocsOfflineAvailable` in `docs-offline-pin-core.ts` → `hydrateDocsCollabForOffline` in `docs-pin-hydrate.ts`), 40 Dexie `get` + 20 `put`. A Doc is seeded once; later loads skip it.
  - Calendar: few IndexedDB calls; JS time is Temporal conversions and `CalendarTimelineView`, with 0.8 forced layouts/s.
  - Chat and Meet page: 4 IndexedDB queries in 15 s; the cost is native browser time (*other*), about 48 tasks/s with no layout.
  - Home: 1.4 ms/s, push leader lock and presence heartbeat only.

## Attribution

CPU profiles at 4x of the source-mapped build, self time per source module. Load profiles run from navigation to 10 s after the page settles; times include the throttle factor.

**Entry chunk (1,956 KiB raw), by source** (`source-map-explorer`): npm packages 1,067 KiB, app source 880 KiB. The largest parts that no sign-in or Home render needs:

| Part | Raw KiB | Used by |
|---|---|---|
| `@js-temporal/polyfill` + `jsbi` | 152 | dates across apps; Home only formats a few |
| `src/settings-core` | 102 | the Settings dialog |
| `yjs` + `lib0` + `src/lib/collab` + `src/lib/versions` | 125 | Docs/Sheets collaboration and version history |
| `zod` + `react-hook-form` | 122 | forms (settings, dialogs) |
| `src/lib/rtc` + `src/meet-core` + `src/presence-core` | 153 | Meet, collab and presence |
| `rrule` | 44 | recurring events |
| `uqr` | 10 | QR codes (device pairing) |

`react-dom` (207), `dexie` (100), `src/lib/offline` (144) and `src/lib/api` (87) are needed on every page.

**Chat channel load (5.9 s profile):** `@tiptap/core` 690 ms, `prosemirror-view` 350 ms, `prosemirror-model` 93 ms, `tiptap-markdown` 87 ms, `prosemirror-state` 58 ms: about 1.3 s of the page's CPU goes to building one read-only Tiptap editor per message (`chat-message.tsx:101`). React 377 ms, Dexie 314 ms.

**Calendar week load (7.1 s profile):** `@js-temporal/polyfill` 496 ms + `jsbi` 99 ms, Dexie 480 ms (mostly `onsuccess` callbacks), `parseMirrorRows` (`JSON.parse` of every cached row, `src/lib/offline/core/mirror-cache.ts:41`) 284 ms, `CalendarTimelineView` 199 ms, `TimeLine.measureLaneCaps` 47 ms.

**Docs load (5.8 s profile):** `tiptap-pagination-plus` 214 ms (one function, `PaginationPlus.js:526`, 174 ms), React 241 ms, `use-text-editor-fit-scale` and `text-editor-page-columns` 37 ms each (layout reads).

**Home load (5.0 s profile):** little JS of its own. The largest single item is a 116 ms `new RTCPeerConnection` from the presence mesh dialing room peers (`presence-core` → `RtcPeerMesh.dialRoomPeers` → `MeshPeerDialer.makePc`); the same call shows 80–120 ms on Docs and Calendar loads. In this lab the peers were the test user's earlier sessions, so this is a note for the presence work, not a task here.

**Idle, Home and Chat:** almost no app JS. Home spends 12 ms of JS in 15 s (push leader lock, presence heartbeat). Chat's idle cost (6 ms/s) is native browser time (`(program)` in the profile, *other* in the trace), not app code; the trace shows ~48 tasks/s with no layout, which fits a running animation or timer-driven paint.

## Hot spots

Ordered by how much a phone user gains. Each is a Task under #2780.

| # | Hot spot | Evidence | Task |
|---|---|---|---|
| 1 | Chat renders every message through its own read-only rich-text editor | Chat: score 30, TBT 1,921 ms, LCP 13.9 s. About 1.3 s of the load's CPU (4x) is Tiptap/ProseMirror building one editor per message (`chat-message.tsx:101`) | #2787 |
| 2 | One 612 KiB (gzip) entry chunk for every page, sign-in included | Sign-in LCP 4.3 s, Home 6.6 s. Temporal, settings, Yjs/collab, RTC/Meet, forms and `rrule` (~700 KiB raw) are in it without sign-in or Home needing them | #2788 |
| 3 | Drive is busy during a new device's first offline sync | 66.7–87.6 ms/s at 4x while the sync runs (about 3 min for 54 Docs; 1.2 ms/s after): a spinner per queued row (760 `animationiteration` events in 15 s), ~40 Dexie reads/s, and y-indexeddb re-opens that grow with every Doc downloaded | #2789 |
| — | ~~Docs and Drive rebuild a hidden document copy every ~3 s~~ | Not a repeat: each call is the first offline download of a different Doc, one per 3 s. Docs idles at 4.2 ms/s once that is done | #2790 (closed) |
| 5 | Calendar ships Tailwind's base once per web component | ~549 KiB of the 924 KiB `calendar-app` chunk is inline CSS (13 copies of the preamble); script evaluation 2.7 s on the simulated phone | #2791 |
| 6 | Calendar does its date maths in the Temporal polyfill and re-reads every cached row | Week load at 4x: Temporal + `jsbi` 595 ms, `parseMirrorRows` 284 ms; idle 22.5 ms/s with 0.8 forced layouts/s | #2792 |
| 7 | Sheets, Chat and the meeting page load the full text editor on open | `text-editor-extensions` (232 KiB gzip) on all three; Sheets imports it statically through comments | #2793 |
| 8 | Layout shift on Contacts, the meeting page and Home | CLS 0.486 (Contacts, every run), 0.27 (meeting page), up to 0.14 (Home) | #2784 |
| 9 | No compression or cache headers for `/assets` in the shipped `.htaccess` | On a host without `mod_deflate`: sign-in score 55 / LCP 13.0 s (vs 75 / 4.3 s with gzip), Home 55 / 15.3 s (vs 66 / 6.6 s); JS on the wire 1,965 vs 619 KiB | #2794 |

Not filed here: `publish-element-height` shows up in every profile (50–120 ms per load at 4x) and the Meet in-call cost; a separate Meet thread is fixing both. The presence mesh's `new RTCPeerConnection` on every page load (80–120 ms at 4x) was measured against stale peers from earlier test sessions, so it needs a real multi-user measurement before it is a task.

## Choices made for this baseline

The product lead was not available; these choices are mine and can be changed in review.

- Contacts list measured instead of the Mail list (Mail is unshipped).
- "Meet lobby" is the meeting page a link opens (`/meet/meetings/<id>`), before joining. The pre-join device check needs a camera and is not reachable headless.
- Cold load after sign-in, not a warm repeat visit: it is the worst case a phone user meets after every update, and the one that regresses first.
- Apache gzip front instead of `vite preview` directly: matches the Docker image and most hosts. The shipped `.htaccess` has no compression rule; that gap is its own task.
- Simulated throttling (Lighthouse's default) for the budget, applied throttling only as a cross-check.
- Targets of 4.0 s LCP and score 80 instead of Google's 2.5 s "good" LCP, as a first milestone that is reachable.
