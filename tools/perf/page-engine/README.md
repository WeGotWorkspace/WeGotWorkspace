# Docs page engine bench

Compares our own Docs page engine with `tiptap-pagination-plus` (#3308, spec in
[`.agents/specs/3308-docs-page-engine/`](../../../.agents/specs/3308-docs-page-engine/spec.md)).
Two checks, both against the local dev stack only:

- **`compare.mjs`**: the block-on-page diff. It opens each document once with the library
  and once with the engine, and for every top-level block compares the page its top is on and
  the page its bottom is on. The engine is ready to replace the library when every row says
  0 differing blocks. The command exits 1 on any difference.
- **`bench.mjs`**: open time and key-to-screen latency. It opens a book with the CPU slowed
  down and waits until the page count has settled. Then it types keys in the middle of the
  book at 1x, 4x and 6x, for each paper and engine.

The engine is switched per browser with the `wgw.docs.pageEngine` localStorage key
(`library`, the default, or `engine`).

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

## Run

```bash
node tools/perf/page-engine/compare.mjs
```

Arguments pick documents (`100 500 1000 shapes`, all by default). `WIDTHS=1280,600` sets the
window widths and `PAPER=a4` sets the paper.

```bash
node tools/perf/page-engine/bench.mjs
```

Arguments pick book sizes (all by default). Environment variables:

- `PAPERS=a4,none`, `ENGINES=library,engine`: which runs to do.
- `OPEN_RATE=4`: CPU slowdown while opening.
- `RATES=1,4,6`: CPU slowdowns while typing.
- `KEYS=20`: keys per burst.
- `WHERE=0.5`: where in the book the caret goes.

Both print a Markdown table for the PR and write JSON to `results/`, which git ignores.

## What the numbers mean

- **Pages with content**: pages that hold a block. The library can draw one or two empty
  pages past the end of a long book; `compare.mjs` reports that count but does not compare it.
- **Editable**: from navigation until the editor accepts input.
- **Pages done**: until the page count has stopped changing.
- **Key p50 / p95**: from `keydown` until the frame after it has been painted.

The flag-on build draws no pages yet (chunk `engine-render`). Its key latency is the cost of
measuring and placing the pages, without the library's floats. The library draws pages.
