Source: #2780 (body-hash: 478a19c3)
Goal: WeGotWorkspace/Product#174

# Performance budget for the web apps

Technical translation of Epic [#2780](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2780). The baseline it is built on is in [baseline.md](./baseline.md); how it was measured is in that file too.

## Goal

The web apps get a performance budget that CI enforces as a ratchet: it can only get stricter, and loosening it needs a written reason and code-owner review. Three budgets, each with its own tool and its own place in CI:

1. **JS bundle budget** per entry and per app route, in gzip and brotli bytes. Deterministic; runs on every PR in the `build` job.
2. **Lighthouse budget** per page on a simulated low-cost phone (mobile preset, default simulated throttling): Performance score, LCP, TBT, CLS and JS bytes on the wire. Noisy; runs nightly and on PRs labeled `run-perf`.
3. **Idle main-thread budget**: what the main thread does per second on an open screen nobody touches, with the CPU throttled 4x. Runs next to Lighthouse.

The real-device tests on a Galaxy A23 and A06 (#2640) showed the cost on phones is the app around the video, not the video: React re-renders, style and layout on the main thread. Lighthouse alone misses that, so the idle budget is part of this spec and not a later add-on.

## Non-goals

- Fixing slow pages or heavy chunks. Each clear hot spot from the baseline is its own Task under the Epic.
- The Meet in-call re-render cost and `publish-element-height`: a separate Meet thread is fixing those now. The idle harness covers the call screen once it can run headless.
- Real-device runs in CI. The budget runs on emulation; real devices stay a manual check before releases.
- Mail: unshipped (the route redirects to Home). It joins the page list when it ships.
- A merge-queue Lighthouse gate. Too slow and too noisy for every PR; the bundle budget is the per-PR gate.

## Affected packages

- tools: `tools/bundle-size-ratchet.mjs` + baseline + test; `tools/perf/` (seed, gzip front, Lighthouse runner, idle trace, trace summary, baselines, tests).
- .github: `ci.yml` (`build` job step), new `perf-budget.yml`, `CODEOWNERS`.
- .agents: `POLICY.md` rows, code-review skill rule text.
- packages/apps: none (the e2e stack is reused, no app code).

## Technical constraints

- **Measure a production build only.** `vite build` + `vite preview`, never the dev server. Dev builds ship unminified React with dev checks and are several times slower.
- **Serve it like a host does.** `vite preview` gzips responses itself, but a real install does not run it. The shipped `.htaccess` sets no compression, so a zip install depends on the host; the Docker image enables `mod_deflate` with Debian's defaults. The budget measures through an Apache front with those same content types, so numbers match a typical install. Uncompressed numbers (a host without `mod_deflate`) are in the baseline for comparison.
- **Cold, signed in.** Each run: fresh browser profile, sign in through the login form, then drop the service worker, Cache Storage and HTTP cache, and run Lighthouse with `disableStorageReset` so the session (localStorage) survives. This is the first visit after login, the worst case a phone user hits after an update.
- **Same data every time.** `wgw:dev-install` users and seed plus a perf seed: 40 Drive files in 4 folders, 12 small Markdown files, a ~2,500-word Doc with headings, lists and tables, a 400-row × 10-column sheet with formulas, 150 messages in the Team channel from two users, one meeting.
- **Median of five, interleaved.** Pages run in rounds (all pages once, then again), so drift on the host spreads over every page. The runner waits for a quiet host before a run (1-minute load average under a limit) and records the load.
- **Pinned tools.** `lighthouse` from npm at an exact version, Playwright's pinned Chromium, so a tool upgrade is its own PR that re-seeds the baselines.
- **Baselines from CI, not laptops.** The numbers in [baseline.md](./baseline.md) are from one Mac; they set the targets and the order of the hot spots. The ratchet baselines are seeded from two weeks of report-only CI runs, because CI runners are slower and noisier.

## Budgets

### 1. JS bundle (every PR, `build` job)

Keys and rules:

| Key | What it measures |
|---|---|
| `entry` | Static import closure of the module script in `index.html` |
| `route:<app>` | Static closure of the app's lazy chunk minus `entry` (calendar, contacts, docs, sheets, drive, notes, tasks, meet, settings, admin) |
| `total` | All JS in `dist/assets` (includes workers and import/export parsers) |

- Gate on gzip level 9 (what most hosts send); brotli quality 11 is recorded next to it.
- Fail when a key grows more than 1% or 2 KiB over its baseline (whichever is larger). Fail when it shrinks by more than that and the baseline was not lowered, so the ratchet stays tight. `update` only lowers.
- Raising a number is a hand edit with a `reason` and code-owner review.

Long-term targets (not gates; hot-spot tasks work toward them):

| Key | Baseline gzip | Target gzip |
|---|---|---|
| `entry` (loaded by every page, sign-in included) | 612 KiB | 250 KiB |
| JS the sign-in page needs | 614 KiB (the whole entry) | 150 KiB |
| `route:<app>` for list apps (Contacts, Drive, Calendar, Tasks, Notes, Admin) | 33–519 KiB | 150 KiB each |
| `route:<app>` for editors and Meet (Docs, Sheets, Meet) | 441–626 KiB | 300 KiB each |

### 2. Lighthouse (nightly + `run-perf` label)

Pages: sign-in, Home, Contacts list, Calendar week, Drive list, Docs editor, Sheets, Chat channel, Meet meeting page (URLs and data in [baseline.md](./baseline.md#how-it-was-measured)). TBT is the lab proxy for INP; the idle budget below covers steady state. For Sheets, neither LCP nor the performance score is gated until Lighthouse's simulated LCP agrees with applied throttling ([baseline.md](./baseline.md#sheets-simulated-lcp-is-not-credible)): the simulated score of 92 comes from the same impossible 1.2 s paint (applied throttling gives 52). Speed Index takes LCP's place with the LCP margin; TBT, CLS and JS on the wire stay gated.

Per page, the median of five runs must not be worse than the baseline by more than:

| Metric | Margin |
|---|---|
| Performance score | −5 points |
| LCP | +10% or +250 ms (larger) |
| TBT | +25% or +50 ms (larger) |
| CLS | +0.02 |
| JS on the wire | +2% |

These are starting margins. On this Mac single runs varied a lot (TBT up to about 4x the median on one run under host load, one Calendar LCP run +40%), but the median of five absorbed those outliers (see [baseline.md](./baseline.md#spread)). When the check switches to gating (`chunk-gate`), each margin becomes twice the largest night-to-night move of the CI median over the two report-only weeks, and never smaller than the value in this table. `update` tightens a page only when the last three nightly medians all beat its baseline by more than the margin.

Targets on the mobile preset (where every page should get to; hot-spot tasks work toward them):

| Metric (mobile preset) | Target for every page | Baseline range |
|---|---|---|
| Performance score | 80 or more | 30–75 (Sheets left out) |
| LCP | 4.0 s or less (2.5 s for sign-in) | 4.3–13.9 s (Sheets left out) |
| TBT | 200 ms or less | 46–1,921 ms |
| CLS | 0.05 or less | 0–0.486 |

Google's "good" LCP (2.5 s) is not reachable for a signed-in single-page app on the simulated slow 4G link while the entry chunk alone takes about 3 s to download; 4.0 s is the first milestone.

### 3. Idle main thread (nightly + `run-perf` label)

Per screen: settle 10 s, trace 15 s with no input, CPU 4x, mobile viewport. On Docs and Drive, measure after the offline first sync has drained. Opening either on a fresh profile downloads every Doc for offline use at one request per 3 s; that takes minutes and kept both screens busy through a 10 s and a 60 s settle in the baseline ([correction](./baseline.md#idle-main-thread-cpu-4x-median-of-3)). The trace waits until IndexedDB `meta["docs:auto-sync:body-progress"]` (in `wgw-offline-<account>`) shows `running: false` and `synced + failed === total` for a few seconds in a row (an aborted run briefly writes `running: false` too), reloads, then settles 10 s; a sync that does not drain fails the run. On Drive that record is written after the file-content queue, so it covers both. Home, Chat, Calendar and the meeting page do not start this sync and keep the plain 10 s settle. The first sync itself is measured separately, report-only. Self time per second grouped like the DevTools Summary (scripting, style+layout, paint, other), plus tasks, layouts, forced layouts and style recalcs per second.

- Fail when busy ms/s grows by more than 2 ms/s or 25% (larger), or layouts/s or forced layouts/s by more than 0.5.
- Target: every idle screen at most 5 ms/s busy at 4x CPU, and no layout while nothing on screen changes.

## How CI enforces it

| Budget | Tool | Where | Blocks |
|---|---|---|---|
| JS bundle | `tools/bundle-size-ratchet.mjs check` | `ci.yml` → `build` job, after `pnpm run build`; `pnpm run check:bundle-size` locally | Every PR and the merge queue |
| Lighthouse | `tools/perf/lighthouse-ratchet.mjs check` on the runner's JSON | `perf-budget.yml`: nightly on `main`, `workflow_dispatch`, PRs labeled `run-perf` | Report-only for two weeks; then a nightly failure opens or comments on "Performance budget exceeded", and a `run-perf` PR fails its check |
| Idle main thread | `tools/perf/idle-ratchet.mjs check` | `perf-budget.yml`, same stack and schedule | Same as Lighthouse |

The baselines (`tools/bundle-size-baseline.json`, `tools/perf/lighthouse-baseline.json`, `tools/perf/idle-baseline.json`) are in `.github/CODEOWNERS`, like the file-size and hook-size baselines.

## Hot spots in the baseline

The baseline ([baseline.md](./baseline.md#hot-spots)) found these; each is a Task under #2780, and none is fixed by this spec:

- Chat builds a read-only text editor per message: score 30, TBT 1,921 ms (#2787).
- One 612 KiB (gzip) entry chunk for every page, sign-in included (#2788).
- Drive is busy during a new device's first offline sync: 66.7–87.6 ms/s at 4x CPU for the minutes the sync takes (1.2 ms/s after). Sources: a spinner per queued row (53 animations, 760 `animationiteration` events in 15 s into React), ~40 IndexedDB reads per second, and y-indexeddb re-opens that grow with every Doc downloaded (#2789).
- Calendar ships Tailwind's base once per web component (#2791), and spends its load and idle time in the Temporal polyfill and in parsing every cached row (#2792).
- Sheets, Chat and the meeting page load the full text editor on open (#2793).
- Layout shift on Contacts, the meeting page and Home (#2784).
- The shipped `.htaccess` sends app files uncompressed and without long caching; on a host without `mod_deflate` sign-in drops from score 75 to 55 and LCP from 4.3 s to 13.0 s (#2794).

After the first sync, the idle target (5 ms/s) is met by Home (1.4), Drive (1.2) and Docs (4.2); Chat (6.3) and the meeting page (7.4) are close, Calendar (22.5) is not (#2792).

## Edge cases

- A dependency bump that grows a chunk: the bundle check fails; the PR raises the number with a reason (code-owner review) or splits the import.
- A new lazy app: missing from the route table → the check fails and names the table to update.
- Vite renames a chunk: the route table matches by prefix; a rename is a one-line table change.
- CI runner hardware changes: Lighthouse and idle numbers jump for every page at once. Re-seed both baselines in one PR with the before/after medians in its description.
- Lighthouse or Chromium upgrade: its own PR, re-seeds the Lighthouse baseline.
- A page that errors (sign-in fails, seed missing): the run counts as failed, not as a fast page.
