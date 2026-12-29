# Perf harness: speed floor per app page

Measures every app page on a seeded production build and keeps two tighten-only budgets
(#3276, Epic #2780):

- **Lighthouse** performance score per page. Target 80 for every page (product lead,
  2026-12-29). Until a page gets there, its score may not drop: `lighthouse-baseline.json`
  holds a floor per page. From 80 on, 80 is that page's hard minimum.
- **`ready` time** per view: how long until the user's own content shows (not the shell).
  `ready-baseline.json` holds a ceiling per view. Lighthouse mostly measures the shell: Tasks
  scored 89 while its list took 11 s, so this second budget guards what Lighthouse misses.

The bundle-size ratchet (`tools/bundle-size-ratchet.mjs`) stays next to it: it catches the
cause early, these two catch the effect. Rules in short below; the policy is the
"Speed floor" row in [`.agents/POLICY.md`](../../.agents/POLICY.md), the design is in
[`.agents/specs/2780-perf-budget/spec.md`](../../.agents/specs/2780-perf-budget/spec.md).

## Run it locally (one command)

Once per checkout, a dev install (the same as for the live e2e tier):

```bash
pnpm install --frozen-lockfile
```

```bash
composer --working-dir packages/api install --no-interaction --prefer-dist
```

```bash
cp packages/api/.env.example packages/api/.env && sed -i 's/^APP_ENV=.*/APP_ENV=local/; s/^APP_DEBUG=.*/APP_DEBUG=true/' packages/api/.env && php packages/api/artisan key:generate --force
```

```bash
php packages/api/artisan wgw:dev-install
```

Then:

```bash
pnpm run perf
```

That builds the apps (production, live API), starts the API on :9080 if nothing answers there
(four PHP workers), seeds once per dev install, serves the build behind the gzip front, runs
the `ready` runner and Lighthouse (5 rounds each), and prints the tables. Results go to
`tools/perf/results/latest/` (`summary.md`, `summary.json`, the raw runs). A full run takes a
large amount of time; for a quick look:

```bash
PERF_RUNS=1 PERF_PAGES=home,tasks PERF_SKIP_BUILD=1 pnpm run perf
```

| Env | Default | What |
|---|---|---|
| `PERF_RUNS` | 5 | Rounds per page (interleaved: every page once, then again) |
| `PERF_PAGES` | all | Comma list of page keys: `login,home,mail,calendar,contacts,tasks,notes,drive,docs,sheets,chat,meet` |
| `PERF_OUT` | `tools/perf/results/latest` | Results folder |
| `PERF_SKIP_BUILD` | 0 | `1` reuses `packages/apps/dist` |
| `PERF_LIGHTHOUSE` / `PERF_READY` | 1 | `0` skips that runner |
| `PERF_CHROME` | Playwright's Chromium | A Chromium binary of your own (numbers then differ from CI) |
| `PERF_IMAP_HOST` | unset | The test Dovecot (`docker compose -f compose.dev.yml --profile imap up -d dovecot`); without it the Mail page is skipped |
| `PERF_CHECK` | `report` | `gate` exits 1 when a page fails its floor or ceiling; `0` skips the check |

The seed is not idempotent. It runs when `apps/wegotworkspace/wgw-content/perf-seed.json` is
missing; a fresh `wgw:dev-install` (new database) needs that file removed too.

## Compare a branch with `main`

Local numbers are only comparable with local numbers from the same machine, so measure both
sides here, one after the other, with nothing else heavy running:

```bash
git switch main && PERF_OUT=/tmp/perf-main pnpm run perf
```

```bash
git switch my-branch && PERF_OUT=/tmp/perf-branch pnpm run perf
```

```bash
node tools/perf/budget.mjs compare /tmp/perf-main /tmp/perf-branch
```

The comparison is a Markdown table per page: Lighthouse score, LCP, TBT, cold and warm `ready`
and API requests, base → head with the change. Both runs share the seed (it is in the
database, not the build), so only the code differs. Add `PERF_PAGES=` to both runs to measure
only the pages you changed.

In CI, add the `run-perf` label to the pull request: the `Perf budget` workflow measures the
branch on its own runners and writes the same tables to its step summary. Compare them with the
latest nightly on `main` (Actions → Perf budget → a `schedule` run), or download both
`perf-results-*` artifacts and run `budget.mjs compare` on them.

## What is measured

| Page | URL | `ready` selector (first own content) |
|---|---|---|
| Sign-in | `/login` (signed out) | the password field |
| Home | `/overview` | a link under "Pick up where you left off" |
| Mail | `/mail` | a seeded message ("Big thread …") |
| Calendar week | `/calendar/week/<today>` | a seeded event |
| Contacts | `/contacts/all` | a seeded contact |
| Tasks | `/tasks` | a seeded task |
| Notes | `/notes/all` | a seeded note |
| Drive | `/drive?view=folder&path=My Drive/Perf Big Folder` | a seeded file |
| Docs editor | `/docs?file=users/admin/Quarterly plan.md` | the first section heading |
| Sheets | `/sheets?file=users/admin/Sales 2026.ycsv` | the first data cell |
| Chat channel | `/meet/channels/<Team channel>` | the newest seeded message |
| Meeting page | `/meet/meetings/perf-meet-page` | the meeting's title (before joining) |

The table lives in [`pages.mjs`](pages.mjs); both runners use it.

**Seed** ([`seed.mjs`](seed.mjs), deterministic PRNG): the dev seeders (calendars, notes, 5,040
contacts), 3,000 calendar events (30% within ±14 days of today), 2,000 notes, 3,000 tasks in
three lists, 600 Drive files in one folder, a ~2,500-word Doc with headings, lists and tables,
a 400 × 10 sheet with formulas, 150 chat messages from two users, one meeting room, and with
`PERF_IMAP_HOST` a 2,000-message mailbox. Sizes: `PERF_EVENTS`, `PERF_NOTES`, `PERF_TASKS`,
`PERF_DRIVE_FILES`, `PERF_CHAT`. Changing the seed changes the numbers: re-seed the baselines
from CI in the same PR.

**Lighthouse** ([`lighthouse-run.mjs`](lighthouse-run.mjs)): npm `lighthouse` pinned in
[`package.json`](package.json) and `package-lock.json` (installed with
`npm ci --ignore-scripts --prefix tools/perf`; not part of the pnpm workspace), on the Chromium
build of the repo's pinned Playwright (full Chromium, new headless). Preset: Lighthouse's
default config, which is the mobile form factor with simulated throttling (150 ms RTT,
1.6 Mbps, 4x CPU), performance only. Each run: fresh profile, sign in through the login form,
drop the service worker, Cache Storage and HTTP cache, then Lighthouse with
`disableStorageReset` so the session stays and every byte loads cold. Five runs per page,
interleaved; the median counts. A Lighthouse or Playwright upgrade is its own PR that re-seeds
the floors.

**Gzip front** ([`serve-gzip.mjs`](serve-gzip.mjs)): `vite preview` compresses by itself, but
an install does not run it. The front asks `vite preview` for identity bytes and gzips the same
content types as Debian's `mod_deflate` defaults (what the Docker image enables).

**`ready`** ([`ready-run.mjs`](ready-run.mjs)): desktop viewport, no throttling. Per page and
round: a fresh browser context (no service worker, no IndexedDB), signed in with a token; the
time from the start of the navigation until the `ready` selector is visible is the cold time.
A reload in the same context gives the warm time. Five rounds, interleaved; the median of the
cold time is what the ceiling guards; warm is reported.

**Request counter**: every request that reaches the server during the cold load until ready
plus 3 s (service-worker fetches count, service-worker cache hits do not), split into API and
assets, with the number of repeated identical API requests.

**Render counter** ([`probe.js`](probe.js)): an init script installs a stub
`__REACT_DEVTOOLS_GLOBAL_HOOK__` before React loads. React (production builds too) reports
every commit to it. Per commit the probe walks the fiber tree and counts a component as
rendered when its fiber is new since that root's previous commit and carries React's
`PerformedWork` flag, i.e. the component function ran. Mounts are counted separately. The walk
costs main-thread time, so renders come from one extra round that is not timed.

## Rules

`node tools/perf/budget.mjs check <results>` (rules in [`budget-rules.mjs`](budget-rules.mjs),
unit-tested without a browser):

- **Lighthouse floor**: a page fails when its median score is more than `margin` (5) points
  below its floor. A page whose floor is at or above 80 also fails below 80.
- **Ready ceiling**: a view fails when its median cold `ready` time is above its ceiling by more
  than 25% or 500 ms, whichever is larger.
- A page or view may carry a `margin` of its own in the baseline file (for a page whose runs are
  noisier than the rest); it replaces the file's margin for that page.
- A page with good runs in half or fewer of its attempts fails: an error is not a fast page.
- A page that has a floor or ceiling but no results at all is listed as "not measured". That
  fails the check only when gating (a crashed runner is not a pass); a local run of a few pages
  (`PERF_PAGES`) is not failed for the pages it skipped.
- The step summary lists each page as "at target" or "below target (score, gap)".

`node tools/perf/budget.mjs update <results> [<results> ...]` only tightens: floors go up to
the lowest median of the given runs (never above 100; a page at or above 80 gets a floor of at
least 80), ceilings go down to the highest. Pass the last three nightly results, so one lucky
run cannot tighten a budget on noise. `seed` does the same and also gives pages without a
number their first one; use it only on CI results.

Loosening (a lower floor, a higher ceiling, a wider margin for one page or all) is a hand edit
with a `reason` in the baseline file. Both baseline files are in `.github/CODEOWNERS`.

## CI

[`.github/workflows/perf-budget.yml`](../../.github/workflows/perf-budget.yml): nightly on
`main`, `workflow_dispatch`, and pull requests labeled `run-perf`. Two measuring jobs (Lighthouse
and `ready`, each on its own runner with its own stack and seed, the test Dovecot included), then
a report job that merges both, writes the tables to the step summary and uploads them as the
`perf-tables` artifact (raw runs: `perf-results-lighthouse`, `perf-results-ready`).

**Phase 1, report-only** (now): `phase` is `report-only` in `lighthouse-baseline.json`; the
check lists failures and the workflow stays green. The first floors and ceilings come from the
first CI run (Perf budget run 52568486745, 2026-12-29), so the report shows movement from day one.

**Phase 2, gating**, after two weeks of nightly report-only runs, in one PR (code-owner review):

1. Download the `perf-results-*` artifacts of the report-only nights.
2. Set the margins: per page, at least twice the largest night-to-night move of its median, and
   never below the starting margins (5 points; 25% or 500 ms). Write the chosen values and the
   data behind them in the PR.
3. Seed both baselines from the last three nights:
   `node tools/perf/budget.mjs seed <night-1> <night-2> <night-3> --reason "CI nights <dates>"`.
4. Check that each of those nights passes `budget.mjs check <night> --gate`; an unchanged `main`
   should pass 10 out of 10 re-runs.
5. Set `"phase": "gating"` in `lighthouse-baseline.json`.

From then on a failing page fails the `Speed floor report` job, a `run-perf` pull request shows a
red check, and a failing nightly on `main` opens or comments on the issue "Performance budget
exceeded".
