# Docs page engine bench

Checks our own Docs page engine (#3308, spec in
[`.agents/specs/3308-docs-page-engine/`](../../../.agents/specs/3308-docs-page-engine/spec.md))
against the engine it replaced, `tiptap-pagination-plus`. Two checks, both against the local dev
stack only:

- **`compare.mjs`**: the block-on-page diff. For every top-level block it compares the page its
  top is on and the page its bottom is on, read from the page ends as drawn, with the old
  engine's breaks at a 1,280 px window. Those are saved in `reference/` (one file per paper and
  document), because the library is gone. The engine opens each document at every width in
  `WIDTHS`: a page is a printed page, so a narrow window must give the same breaks as a wide
  one. Every row must say 0 differing blocks. The command exits 1 on any difference.
- **`bench.mjs`**: open time and key-to-screen latency. It opens a book with the CPU slowed
  down and waits until the page count has settled. Then it types keys in the middle of the
  book at 1x, 4x and 6x, for each paper. It also reports the engine's own work per key.

## Set up

Do the dev install from [`../README.md`](../README.md) once, then start the API and a
production build of the apps:

```bash
packages/api/scripts/dev-php-server.sh
```

```bash
VITE_WGW_USE_LIVE_API=1 VITE_WGW_API_BASE_URL=/api/v1 pnpm exec turbo run build --filter=@wgw/apps
```

```bash
cd packages/apps && WGW_PROXY_TARGET=http://127.0.0.1:9080 pnpm exec vite preview --port 4174 --strictPort
```

Seed the books (100, 500 and 1,000 A4 pages of deterministic text, figures and tables) and the
shapes document (lists, a quote, code, empty paragraphs, hard breaks, a long table, a row taller
than a page, forced breaks) into the Team drive:

```bash
node tools/perf/page-engine/seed.mjs
```

The seed is deterministic, so the saved reference matches a fresh seed.

## Run

```bash
node tools/perf/page-engine/compare.mjs
```

Arguments pick documents (`100 500 1000 shapes`, all by default). `WIDTHS=1280,600` sets the
window widths and `PAPER=a4` the paper. `DATA=1` compares the engine's breaks as data instead
of as drawn. `RECORD=1` saves the reference again; it needs a build from before the library
was removed, where the `wgw.docs.pageEngine` localStorage key picks the engine.

```bash
node tools/perf/page-engine/bench.mjs
```

Arguments pick book sizes (all by default). Environment variables:

- `PAPERS=a4,none`: which papers to run.
- `ENGINES=engine`: `library,engine` on a build from before the library was removed.
- `OPEN_RATES=4`: CPU slowdowns to open at, each in a fresh browser context.
- `OPEN_RATE=4`: the open after which the typing runs.
- `RATES=1,4,6`: CPU slowdowns while typing.
- `KEYS=20`: keys per burst.
- `WHERE=0.5`: where in the book the caret goes.

Both print Markdown tables for the PR and write JSON to `results/`, which git ignores.

## What the numbers mean

- **Pages with content**: pages that hold a block. The library could draw an empty page past
  the end of a long book; `compare.mjs` reports the drawn count but does not compare it.
- **Editable**: from navigation until the editor accepts input.
- **Pages done**: until the page count has stopped changing.
- **Key p50 / p95**: from `keydown` until the frame after it has been painted.
- **Engine per key**: the page engine's measuring, placing and drawing per key, from its running
  totals. The rest of a key's time is the editor and the browser, with or without pages.
