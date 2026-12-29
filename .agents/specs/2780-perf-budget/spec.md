Source: #2780 (body-hash: 478a19c3)
Goal: WeGotWorkspace/Product#174

# Performance budget for the web apps

Technical translation of Epic [#2780](https://github.com/WeGotWorkspace/WeGotWorkspace/issues/2780). The baseline it is built on is in [baseline.md](./baseline.md); how it was measured is in that file too.

## Goal

The web apps get a performance budget that CI enforces as a ratchet: it can only get stricter, and loosening it needs a written reason and code-owner review. Four budgets, each with its own tool and its own place in CI:

1. **JS bundle budget** per entry and per app route, in gzip and brotli bytes. Deterministic; runs on every PR in the `build` job.
2. **Lighthouse speed floor** per page on a simulated low-cost phone (mobile preset, default simulated throttling): target score 80, a tighten-only floor per page until then; LCP, TBT, CLS and JS bytes on the wire reported. Noisy; runs nightly and on PRs labeled `run-perf`.
3. **Idle main-thread budget**: what the main thread does per second on an open screen nobody touches, with the CPU throttled 4x. Runs next to Lighthouse.
4. **Ready time** per view: until the user's own content shows, a tighten-only ceiling per view (#3276). Runs next to Lighthouse.

The real-device tests on a Galaxy A23 and A06 (#2640) showed the cost on phones is the app around the video, not the video: React re-renders, style and layout on the main thread. Lighthouse alone misses that, so the idle budget is part of this spec and not a later add-on.

## Non-goals

- Fixing slow pages or heavy chunks. Each clear hot spot from the baseline is its own Task under the Epic.
- The Meet in-call re-render cost and `publish-element-height`: a separate Meet thread is fixing those now. The idle harness covers the call screen once it can run headless.
- Real-device runs in CI. The budget runs on emulation; real devices stay a manual check before releases.
- A merge-queue Lighthouse gate. Too slow and too noisy for every PR; the bundle budget is the per-PR gate.

## Affected packages

- tools: `tools/bundle-size-ratchet.mjs` + baseline + test; `tools/perf/` (seed, gzip front, Lighthouse runner, `ready` runner with render and request counters, speed-floor rules and baselines, tests; idle trace and trace summary later).
- .github: `ci.yml` (`build` job step), new `perf-budget.yml`, `CODEOWNERS`.
- .agents: `POLICY.md` rows, code-review skill rule text.
- packages/apps: none (the e2e stack is reused, no app code).

## Technical constraints

- **Measure a production build only.** `vite build` + `vite preview`, never the dev server. Dev builds ship unminified React with dev checks and are several times slower.
- **Serve it like a host does.** `vite preview` gzips responses itself, but a real install does not run it. The shipped `.htaccess` sets no compression, so a zip install depends on the host; the Docker image enables `mod_deflate` with Debian's defaults. The budget measures through a small gzip front (`tools/perf/serve-gzip.mjs`) that compresses the same content types `mod_deflate` does by default, so numbers match a typical install.
- **Cold, signed in.** Each run: fresh browser profile, sign in through the login form, then drop the service worker, Cache Storage and HTTP cache, and run Lighthouse with `disableStorageReset` so the session (localStorage) survives. This is the first visit after login, the worst case a phone user hits after an update.
- **Same data every time.** `wgw:dev-install` users and seed plus a deterministic perf seed (`tools/perf/seed.mjs`): 3,000 calendar events, 2,000 notes, 3,000 tasks in three lists, the large contacts profile, 600 Drive files in one folder, a medium Doc with headings, lists and tables, a 400-row × 10-column sheet with formulas, 150 messages in the Team channel, one meeting, and a 2,000-message mailbox on a test Dovecot.
- **Median of five, interleaved.** Pages run in rounds (all pages once, then again), so drift on the host spreads over every page. Each run records the host's load average; Lighthouse and ready run on separate CI runners so they do not slow each other.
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

### 2. Lighthouse speed floor (nightly + `run-perf` label)

Decided in #3276 (product lead, 2026-12-29): **every app page should reach a Lighthouse performance score of at least 80.** Most pages are below that, so the target is enforced as a tighten-only floor per page: CI fails on a clear regression, every improvement raises the floor, and once a page reaches 80, 80 is its hard minimum.

Pages: sign-in, Home, Mail, Calendar week, Contacts, Tasks, Notes, Drive, Docs editor, Sheets, Chat channel, meeting page. URLs, `ready` selectors and seed: [`tools/perf/README.md`](../../../tools/perf/README.md#what-is-measured) and `tools/perf/pages.mjs`. Mail runs against CI's test Dovecot.

**Preset (recorded here, pinned in the harness):** npm `lighthouse` 13.9.1, exact, with its own lockfile (`tools/perf/package.json`, `tools/perf/package-lock.json`); the full Chromium build of the repo's pinned `@playwright/test` (1.66.1 at the time of writing), new headless mode; Lighthouse's default config, i.e. the **mobile** form factor with **simulated throttling** (150 ms RTT, 1.6 Mbps, 4x CPU), performance category only; a cold signed-in load through the gzip front (fresh profile, sign-in through the form, service worker, Cache Storage and HTTP cache dropped, `disableStorageReset`); **median of 5 runs, interleaved** by round. A Lighthouse or Playwright upgrade is its own PR that re-seeds the floors.

Rules (`tools/perf/budget-rules.mjs`, `tools/perf/lighthouse-baseline.json`):

| Rule | Value |
|---|---|
| Target | 80, written in the baseline file |
| Fails when | the median score is more than the margin below the page's floor; for a page whose floor is 80 or more, also when the median is below 80 |
| Margin | 5 points (starting value) |
| `update` | raises a floor to the lowest median of the given runs (pass the last three nightlies); never lowers, never above 100; a page whose lowest median is 80 or more gets a floor of at least 80 |
| Loosening | a hand edit with a `reason`, code-owner review |

The score is the gated number. LCP, TBT, CLS and JS on the wire are reported per page next to it; the JS bytes are gated by the bundle ratchet, and our own `ready` time (budget 4) guards what the score misses. Sheets is on the page list as #3276 asks; its simulated score rests on an impossible 1.2 s paint ([baseline.md](./baseline.md#sheets-simulated-lcp-is-not-credible)), so its floor guards regressions only and says little about Sheets' real speed until the simulated LCP agrees with applied throttling.

On the Mac baseline single runs varied a lot (TBT up to about 4x the median on one run under host load, one Calendar LCP run +40%), but the median of five absorbed those outliers (see [baseline.md](./baseline.md#spread)). When the check switches to gating (`chunk-gate`), each margin becomes twice the largest night-to-night move of the CI median over the two report-only weeks, and never smaller than the starting value, so that re-running an unchanged `main` passes 10 out of 10 times.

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

### 4. Ready time (nightly + `run-perf` label)

Lighthouse mostly measures the app shell: Tasks scored 89 while its list took 11 s (perf spike 2026-12-29). `ready` is our own number: the time from the start of a cold navigation (fresh browser context, signed in with a token, desktop viewport, no throttling) until the first piece of the user's own seeded content on that view is visible (`ready` selector per view in `tools/perf/pages.mjs`). Same pages as the Lighthouse floor; median of 5 interleaved runs. Warm `ready` (reload with the service worker and IndexedDB filled), API requests per load and React commits and renders per load (render counter from the spike, one untimed extra run) are reported, not gated.

- `tools/perf/ready-baseline.json` holds a ceiling per view. Fail when the median cold `ready` is above the ceiling by more than 25% or 500 ms (larger; starting values, set from the report-only nights like the Lighthouse margin).
- `update` only lowers a ceiling (to the highest median of the given runs). Raising one is a hand edit with a reason; code-owner review.

## How CI enforces it

| Budget | Tool | Where | Blocks |
|---|---|---|---|
| JS bundle | `tools/bundle-size-ratchet.mjs check` | `ci.yml` → `build` job, after `pnpm run build`; `pnpm run check:bundle-size` locally | Every PR and the merge queue |
| Lighthouse floor and `ready` ceiling | `tools/perf/run.sh` (measure), `tools/perf/budget.mjs check` (both baselines) | `perf-budget.yml`: nightly on `main`, `workflow_dispatch`, PRs labeled `run-perf`; `pnpm run perf` locally | Report-only for two weeks (`phase: report-only` in the Lighthouse baseline); then `phase: gating`: a nightly failure opens or comments on "Performance budget exceeded", and a `run-perf` PR fails its check |
| Idle main thread | `tools/perf/idle-ratchet.mjs check` | `perf-budget.yml`, same stack and schedule | Same as Lighthouse |

The baselines (`tools/bundle-size-baseline.json`, `tools/perf/lighthouse-baseline.json`, `tools/perf/ready-baseline.json`, later `tools/perf/idle-baseline.json`) are in `.github/CODEOWNERS`, like the file-size and hook-size baselines.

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

## Removed since previous revision

- renamed 2. Lighthouse (nightly + `run-perf` label) → 2. Lighthouse speed floor (nightly + `run-perf` label) — #3276 (product lead decision, 2026-12-29) replaced the per-metric Lighthouse margins with a score floor per page and target 80; LCP, TBT, CLS and JS on the wire are reported next to it.
