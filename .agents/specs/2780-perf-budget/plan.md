# Performance budget for the web apps

Derived from [spec.md](./spec.md). Chunk layout matches the child Tasks of Epic #2780. Baseline numbers: [baseline.md](./baseline.md).

## Goal

Three CI ratchets (JS bundle per route, Lighthouse per page, idle main-thread cost per screen) that can only tighten, seeded from the baseline in [baseline.md](./baseline.md), plus one Task per clear hot spot the baseline found.

## Budget

Draws from CI minutes: the bundle check adds seconds to the existing `build` job (it reads the `dist/` that job already builds). The Lighthouse and idle checks need one nightly runner for about 30 minutes (9 pages × 5 runs, 6 screens × 3 runs), plus the same on PRs labeled `run-perf`. Displaces nothing; no existing job changes.

## Non-goals

See [spec.md](./spec.md#non-goals).

## What exists

- Ratchet pattern to copy: tighten-only `update`, check fails on growth and on an unlowered shrink, baseline under code-owner review. `path: tools/hook-size-ratchet.mjs:20` (rules in the header comment) `path: .github/CODEOWNERS:6`
- The `build` job already runs `pnpm run build` and then a check over `dist/` (`check-dist-mock-markers`), so a bundle check slots in after it. `path: .github/workflows/ci.yml:419`
- Lazy app chunks come from `lazyRouteComponent` per app; the shell, Home and sign-in stay in the entry chunk by design (#1628). `path: packages/apps/src/wegotworkspace/src/wegotworkspace-routes.tsx:43`
- The only manual chunk is the scroll-timeline polyfill; everything else is Rollup's default split. `path: packages/apps/vite.config.ts:117`
- `vite preview` proxies `/api` and gzips responses itself; the shipped `.htaccess` sets no compression and no cache headers for `/assets/`. `path: packages/apps/vite.config.ts:102` `path: apps/wegotworkspace/.htaccess:38` (the managed headers block sets security headers only)
- The Docker images enable `mod_deflate`. `path: docker/install/Dockerfile.runtime:50`
- `wgw:dev-install` creates `admin` and `member` with a default password and seeds calendars, notes and contacts. `path: packages/api/routes/console.php:152`
- Nightly live e2e already boots PHP + Vite + SQLite on a runner and opens an issue on failure; the perf workflow follows the same shape. `path: .github/workflows/nightly-live-e2e.yml:1`
- Mail is unshipped: `/mail` redirects to Home. `path: packages/apps/src/wegotworkspace/src/wegotworkspace-routes.tsx:201`
- There is no Lighthouse, bundle-size or runtime performance check in the repo today.
  ```
  $ git grep -il "lighthouse\|bundle-size\|size-limit" -- .github tools package.json   # no output
  ```

## Considered

Considered: the existing ratchets (`hook-size`, `file-size`, `coverage`) as the model — chosen: same tighten-only rule, same CODEOWNERS review, same `check`/`update` commands, so nobody learns a new workflow. Alternatives:

- `@lhci/cli` with `lighthouserc` assertions — rejected for the gate: its assertions are fixed thresholds (a cliff), not a tighten-only baseline, and its auth flow needs a puppeteer script anyway. We use the `lighthouse` npm module directly with our own sign-in and keep LHCI's JSON format so `lhci upload` can be added later if we want history in a server.
- `size-limit` / `bundlesize` for JS — rejected: per-file globs break on hashed chunk names and cannot express "route closure minus entry". A 150-line script over `dist/` reads the import graph directly.
- Lighthouse in the merge queue — rejected: 9 pages × 5 runs is about 20 minutes and CI runners vary by ±25% on TBT; that would block good PRs. The bundle check is the per-PR gate; Lighthouse and idle run nightly and on demand.
- DevTools (applied) throttling instead of simulated — rejected as the default: it is slower and noisier; simulated is Lighthouse's default and what the spec says. Applied throttling is the cross-check for pages where simulation is off (Sheets, see baseline).
- Thresholds from Google's "good" Web Vitals as hard gates — rejected for now: most pages are far from them (LCP 4–14 s on the mobile preset), so a cliff would fail every run. They are the long-term targets in the spec instead.
- Measuring the dev server — rejected: unminified, React dev checks, no code splitting as shipped.

## Affected packages

- tools (ratchet scripts, perf harness, baselines, tests)
- .github (workflow, `ci.yml` step, CODEOWNERS)
- .agents (POLICY rows, code-review rule text)

## Dependencies

1. `chunk-bundle` first (deterministic, no new stack).
2. `chunk-harness` (seed, gzip front, runners) before `chunk-lighthouse` and `chunk-idle`.
3. `chunk-lighthouse` and `chunk-idle` in parallel once the harness exists; both start report-only.
4. After two weeks of report-only nightlies: seed baselines from CI, switch both to gating (`chunk-gate`).
5. Hot-spot Tasks run in parallel with all of the above; each re-measures with the harness (or the scratch scripts in the baseline) and lowers the baselines in its own PR once the ratchets exist.

## Open decisions

None — every choice for this work is made. Choices made without the product lead (asleep) are listed in [baseline.md](./baseline.md#choices-made-for-this-baseline).

## Invariants

- The bundle check never passes a build whose entry or a route grew past the margin. A wrong change lets the entry creep back up after a hot-spot fix. Proof: `path: tools/bundle-size-ratchet.test.mjs` assertion `fails when a key grows past the margin` (chunk-bundle).
- `update` never loosens a budget: it only lowers bundle sizes and ready ceilings, and only raises Lighthouse floors. A wrong change silently loosens the budget. Proof: `path: tools/bundle-size-ratchet.test.mjs` assertion `update only lowers`, and `path: tools/perf/budget-rules.test.mjs` assertions `updateLighthouse: raises to the worst of several runs, never lowers` and `updateReady: lowers to the worst of several runs, never raises`.
- The Lighthouse runner measures a signed-in, cold load of a production build. A wrong change measures the login redirect, a warm cache or the dev server and reports a fast page. Proof: `path: tools/perf/lighthouse-summary.test.mjs` assertion `measurementProblem: sign-in redirect, cached scripts, runtime error and no score do not count` (such a run counts as an error, and a page with errors in half or more of its runs fails the check); `run.sh` always builds with `vite build` and serves `vite preview`, never the dev server.
- After `chunk-bundle`, `main` builds and passes CI without the perf workflow. Proof: `cmd: pnpm run build && pnpm run check:bundle-size`.

## Chunks

### Chunk A: bundle ratchet

- **id:** `chunk-bundle`
- **Skill:** testing
- **Inputs:** the `build` job builds `dist/` and runs a dist check after it — `path: .github/workflows/ci.yml:419`; ratchet rules to copy — `path: tools/hook-size-ratchet.mjs:20` (rules in the header comment)
- **Done when:** the bundle Task's AC hold; CI `build` job fails on a test PR that imports a large dependency into the shell.
- **Verify with:** `pnpm run build && pnpm run check:bundle-size && tools/node-test.sh tools/bundle-size-ratchet.test.mjs`
- **Parallel with:** `chunk-harness`, hot-spot tasks

### Chunk B: perf harness

- **id:** `chunk-harness`
- **Skill:** testing
- **Inputs:** dev-install users and seed — `path: packages/api/routes/console.php:152`; WebDAV seed helpers — `path: packages/apps/e2e/helpers/drive-seed.ts:9`; the baseline's scratch scripts (described in [baseline.md](./baseline.md#how-it-was-measured))
- **Done when:** `tools/perf/seed.mjs`, `tools/perf/serve-gzip.mjs`, `tools/perf/lighthouse-run.mjs` and `tools/perf/ready-run.mjs` (#3276, from the 2026-12-29 perf spike) run locally with one command (`pnpm run perf`); `tools/perf/idle-trace.mjs` and `tools/perf/trace-summary.mjs` follow in `chunk-idle`, and must reproduce the baseline within its spread. For Docs and Drive idle, that means the post-sync trace (wait for the offline first sync to drain, reload, settle), measured with 3 runs; the 19.9 and 87.6 ms/s rows in the baseline are historical first-sync medians, not the reference.
- **Verify with:** `cmd: PERF_RUNS=3 PERF_PAGES=login,home pnpm run perf` and `tools/node-test.sh tools/perf/budget-rules.test.mjs tools/perf/budget.test.mjs tools/perf/lighthouse-summary.test.mjs tools/perf/serve-gzip.test.mjs`
- **Parallel with:** `chunk-bundle`

### Chunk C: Lighthouse workflow and ratchet

- **id:** `chunk-lighthouse`
- **Skill:** testing
- **Inputs:** `chunk-harness`; nightly workflow shape — `path: .github/workflows/nightly-live-e2e.yml:1`
- **Done when:** `perf-budget.yml` runs nightly and on `run-perf`, uploads the raw runs and the median tables, and `tools/perf/budget.mjs check` reports the Lighthouse floor (target 80) and the `ready` ceiling per page (not yet fails).
- **Verify with:** a `run-perf` run on the branch; `tools/node-test.sh tools/perf/budget-rules.test.mjs`
- **Parallel with:** `chunk-idle`

### Chunk D: idle main-thread ratchet

- **id:** `chunk-idle`
- **Skill:** testing
- **Inputs:** `chunk-harness`
- **Done when:** the idle job runs in `perf-budget.yml` and `idle-ratchet.mjs check` reports per screen.
- **Verify with:** `workflow_dispatch` run; `tools/node-test.sh tools/perf/trace-summary.test.mjs tools/perf/idle-ratchet.test.mjs`
- **Parallel with:** `chunk-lighthouse`

### Chunk E: switch to gating

- **id:** `chunk-gate`
- **Skill:** testing
- **Inputs:** two weeks of nightly medians from chunks C and D
- **Done when:** baselines and margins set from the report-only nights, `phase` set to `gating` in `tools/perf/lighthouse-baseline.json`, the checks fail the nightly (issue) and `run-perf` PRs. The rules are in `.agents/POLICY.md` and the baselines in CODEOWNERS since #3276.
- **Verify with:** `cmd: node tools/perf/budget.mjs check <nightly results> --gate && node tools/perf/idle-ratchet.mjs check` on the last nightly artifacts
- **Parallel with:** none

## Test plan

- [ ] Unit tests (node:test) for each ratchet: growth, unlowered shrink, tighten-only update, tolerance edge, missing key.
- [ ] Unit test for `trace-summary.mjs` on a small fixture trace (nesting, forced layout, self time).
- [ ] One `workflow_dispatch` run of `perf-budget.yml` per chunk, artifact linked on the PR.
- [ ] A throwaway PR that adds a heavy import to the shell: the bundle check fails with the key and both numbers.

## Doc updates (only if user wants)

- `.agents/POLICY.md` rows for the three budgets (chunk-gate).
- `docs/dev-layout.md`: how to run the perf harness locally.
