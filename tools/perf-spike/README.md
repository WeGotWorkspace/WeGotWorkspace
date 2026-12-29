# Performance spike tooling (measurement only)

Throwaway instrumentation for the suite-wide performance spike. Nothing here is
product code, nothing here is imported by the apps, and it is not wired into CI.
Results and recommendations: [`RESULTS.md`](../../RESULTS.md) and
[`RECOMMENDATION.md`](../../RECOMMENDATION.md) at the repository root of this branch.

| File | What |
|---|---|
| `seed.spec.ts` | Heavy dataset on top of the dev seeders (calendar, notes, tasks, drive, docs, sheets, chat) |
| `measure.spec.ts` | Per-app cold/warm load, interactions, idle requests, navigation between apps |
| `probe.js` | Browser init script: long tasks, Event Timing, LCP/FCP/CLS, React commit + render counter |
| `lighthouse.mjs` | Lighthouse (performance only) per main view, signed in, desktop and mobile presets |
| `entry-composition.mjs` | What the entry chunk and each route chunk contain, by source module |
| `summarize.py` | Prints the measurement JSON as compact tables |
| `explore.spec.ts` | ARIA snapshot and screenshot per main view (selector discovery) |
| `profile.spec.ts` | CDP CPU profiles with sourcemap attribution |
| `tasks-timeline.spec.ts` | Request timeline of a cold Tasks load |
| `experiments/` | The two throwaway changes measured in RESULTS.md |
| `results/run1/` | Raw data of the reported run |
| `run-all.sh` | Runs timing, renders and both Lighthouse presets one after another |
| `run-passes.sh` | #3263 re-measure: timing and render passes only, preview ports as variables |
| `seed-mail.spec.ts` | #3263: connect admin's Mail to the local test Dovecot (alice) |
| `compare.py`, `summary.py`, `compare_lib.py` | #3263: before/after tables across run directories |
| `results/run2/` | #3263 re-measure on `main` and `main` + wave-1 PRs; see `REMEASURE.md` at the root of the `perf/remeasure-3263` branch |

## Recipe

All commands from the repository root of a clean checkout of `main`.

```bash
pnpm install --frozen-lockfile
composer --working-dir packages/api install --no-interaction --prefer-dist
sed -i 's/^APP_ENV=production/APP_ENV=local/; s/^APP_DEBUG=false/APP_DEBUG=true/' packages/api/.env  # after the first dev-install created it
tools/with-root-env.sh -- php packages/api/artisan wgw:dev-install
```

```bash
tools/with-root-env.sh -- php packages/api/artisan wgw:seed-dev calendars notes
```

```bash
tools/with-root-env.sh -- php packages/api/artisan wgw:contacts:seed-dev --profile=large --force
```

Start the API with four PHP workers (the built-in server is single-threaded by
default, which would serialise every parallel request and distort waterfalls):

```bash
PHP_CLI_SERVER_WORKERS=4 tools/with-root-env.sh -- bash packages/api/scripts/dev-php-server.sh
```

Seed the rest (needs `node_modules` next to the specs; the symlink is not committed):

```bash
ln -sfn ../../packages/apps/node_modules tools/perf-spike/node_modules
```

```bash
cd tools/perf-spike && npx playwright test seed.spec.ts --reporter=line
```

Seed size, all deterministic (fixed PRNG seed `20261228`; dates are relative to the run day):

| App | Seeded |
|---|---|
| Calendar | 360 dev-seeder events + 3000 JMAP events over three calendars (30% within ±14 days, every 50th weekly ×26) |
| Notes | 1000 dev-seeder notes + 2000 JMAP notes (every 25th has 40 paragraphs) |
| Contacts | 5040 vCards (`--profile=large`) |
| Tasks | 3 lists: 1800 / 900 / 300 tasks with mixed status, priority, due dates, keywords |
| Drive | `My Drive/Spike Big Folder`: 1500 files flat; `My Drive/Spike Tree`: 30 folders × 20 files |
| Docs | `Spike Docs/`: one ~30k-word doc (1500 paragraphs, 60 headings, lists), one ~8k-word, one short; 150 small docs in `Many/` |
| Sheets | `Spike Sheets/`: 5000 × 20 and 1000 × 10 `.ycsv` |
| Chat | Team channel `spike-general` 3000 messages, `spike-random` 1500 (admin and member alternate, every 10th long) |

Environment overrides: `SPIKE_EVENTS`, `SPIKE_NOTES`, `SPIKE_TASKS`, `SPIKE_DRIVE_FILES`, `SPIKE_CHAT`.
The seed is not idempotent: run it once on a fresh dev install. Chat channel ids are
printed by the chat step; pass the busy one to the measurements as `SPIKE_CHANNEL`.

## Measure

Build twice: the normal production build (timings, Lighthouse, bundle sizes) and an
unminified one (component names in the render counts; React stays in production mode).

```bash
pnpm exec turbo run build --filter=@wgw/openapi-types --filter=@wgw/apps
```

```bash
(cd packages/apps && npx vite build --minify false --outDir /tmp/dist-nomin)
```

The unminified build ends with a service-worker size error (its entry is over the 4 MiB
precache limit); the app files are written before that and serve fine.

```bash
(cd packages/apps && WGW_PROXY_TARGET=http://127.0.0.1:9080 npx vite preview --port 4173 --host 127.0.0.1)
```

```bash
(cd packages/apps && WGW_PROXY_TARGET=http://127.0.0.1:9080 npx vite preview --outDir /tmp/dist-nomin --port 4174 --host 127.0.0.1)
```

Lighthouse is not a repo dependency; install it in a scratch folder:

```bash
mkdir -p /tmp/lh && (cd /tmp/lh && npm init -y && npm i lighthouse@12)
```

```bash
SPIKE_OUT=/tmp/spike-run SPIKE_LH_DIR=/tmp/lh SPIKE_CHANNEL=<chat-spike-general-id> tools/perf-spike/run-all.sh
```

```bash
python3 tools/perf-spike/summarize.py /tmp/spike-run/timing.json /tmp/spike-run/renders.json
```

Bundle composition needs a sourcemap build:

```bash
(cd packages/apps && npx vite build --sourcemap --outDir /tmp/dist-sm)
```

```bash
node tools/perf-spike/entry-composition.mjs /tmp/dist-sm calendar-app contacts-app notes-app tasks-app drive-app-with-docs docs-app sheets-app wegotworkspace-meet-live-route
```

`node tools/bundle-size-ratchet.mjs check` prints the gzip/brotli size per route key.

## How the render counter works

`probe.js` installs a stub `__REACT_DEVTOOLS_GLOBAL_HOOK__` before React loads. React
(production builds too) reports every commit to it. Per commit the probe walks the fiber
tree and counts a component (function, class, forwardRef, memo) as rendered when its fiber
object is new since that root's previous commit and carries React's `PerformedWork` flag,
i.e. the component function actually ran. Mounts are counted separately. The walk costs
main-thread time, so the render pass is a separate pass from the timing pass.

## CPU profiles, request timeline, experiments

`profile.spec.ts` records a CDP CPU profile per case and attributes self time to source
files through the sourcemap build (serve `/tmp/dist-sm` on its own port first):

```bash
cd tools/perf-spike && SPIKE_BASE=http://127.0.0.1:4175 SPIKE_DIST=/tmp/dist-sm SPIKE_OUT=/tmp/spike-run/profiles SPIKE_PROFILE=calendar-next npx playwright test profile.spec.ts --reporter=line
```

Cases: `calendar-load`, `calendar-next`, `calendar-idle`, `notes-load`, `tasks-load`,
`contacts-idle`, `docs-long`, `docs-type` (and a few more; see the file).

`tasks-timeline.spec.ts` prints every request of a cold Tasks load with start and end times.

`experiments/` holds the two throwaway changes measured against the same build:
`A-calendar-pending-stable-set.patch` (apply with `git apply`, build, revert) and
`vite.native-temporal.config.ts` + `temporal-native-shim.ts` (build with
`npx vite build --config ../../tools/perf-spike/experiments/vite.native-temporal.config.ts`
from `packages/apps`; it swaps the Temporal polyfill for the browser's own `Temporal`
when present). Neither is a proposed implementation.

## Raw results of the reported run

`results/run1/` holds the raw JSON of the run in `RESULTS.md`, the CPU profile summaries,
the Tasks request timeline, the bundle composition and the generated tables
(`python3 tools/perf-spike/make_tables.py tools/perf-spike/results/run1`).
