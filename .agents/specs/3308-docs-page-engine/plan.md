# Docs page engine: page breaks as data, measured incrementally

Derived from [spec.md](./spec.md). Five small PRs in order, each behind the flag until the last.

## Goal

Replace `tiptap-pagination-plus` and its helper plugins (`page-break-fill`, `page-rows`, `page-columns`) with our own engine. The engine measures the document without pages, works out the breaks in JS, and draws them with decorations. Breaks stay identical to today, and the per-key and open costs of pagination drop to a few ms. See the spec for the rules.

## Budget

Draws from the Epic #2780 performance budget, track 4 (Docs book scale). It displaces the remaining #3308 follow-ups from the book-scale spike (vendoring the library, batching `page-columns` inside the library flow), which this work makes unnecessary.

## Non-goals

- Visible changes to pages (see Open decisions Q1, Q3).
- Headers, footers, page numbers.
- The per-key cost outside pagination (Q2).
- The save path (`use-docs-collab-save.ts`, `docs-collab-save-body.ts`, the save queue): track 1 owns it.

## What exists

- The library is configured with no header, footer or page number; margins are fixed and equal. `path: packages/apps/src/text-editor-core/src/text-editor-pagination.ts:32` (`textEditorPaginationOptions`, `headerLeft: ""` at `:50`).
- Page box: exact paper sizes in CSS px and a 96 px margin. `path: packages/apps/src/lib/page-format.ts:39`, `:47`.
- Paper None maps to layout `continuous`, and pages show only for layout `pages`. `path: packages/apps/src/lib/docs-page-setup.ts:311`; `path: packages/apps/src/text-editor-core/src/use-text-editor-page-setup.ts:10`.
- Forced breaks: fill and pull variables, with `pageEndForBreak` / `breakFillEnd` rules and up to 4 relayout passes. `path: packages/apps/src/text-editor-core/src/text-editor-page-break-fill.ts:24`, `:41`, `:63`.
- Rows taller than a page are stacked by a decoration after a `getBoundingClientRect` pass per row. `path: packages/apps/src/text-editor-core/src/text-editor-page-rows.ts:15`, `:42`.
- Column widths come from a hidden table copy per table, measured one at a time. `path: packages/apps/src/text-editor-core/src/text-editor-page-columns.ts:107`, `:127`.
- Fit to width scales the page column with a transform and exposes the scale in `--text-editor-fit-scale`; print drops the fit. `path: packages/apps/src/text-editor-core/src/text-editor-fit-scale.ts:8`; `path: packages/apps/src/text-editor-core/src/use-text-editor-fit-scale.ts:49`, `:66`.
- The library's page count is patched to divide by the screen scale (#3348). `path: patches/tiptap-pagination-plus@3.1.0.patch` (`screenScaleOf`).
- The page count shown in Docs counts the library's footers. `path: packages/apps/src/docs-core/src/use-docs-page-count.ts:20`.
- Print hides the library's page elements and lets `@page` break the pages; rows, headings and images avoid breaks inside. `path: packages/apps/src/text-editor-core/src/text-editor.css:1360`, `:1389`.
- Pagination is created in one place for every Docs editor (collab editor, plain editor, version history). `path: packages/apps/src/text-editor-core/src/text-editor-extensions.ts:178`; callers `docs-collab/docs-collab-editor.tsx:188`, `src/text-editor.tsx:102`, `src/version-history/version-markdown-body.tsx:37`.
- A prototype placement model with 9 unit tests (line splits, whole boxes, forced breaks, early stop, 200 random edits equal a full reflow). `path: spike/docs-pagination-rebuild` branch, `packages/apps/src/text-editor-core/src/spike-page-flow/page-flow.ts` (commit `a44759bfe`).
- The spike's results: 0 differing blocks at 144/720/1,440 pages and on the shapes document as data; 1.8 ms p50 / 2.8 ms p95 per key at 4x; three rendering gaps (forced break arithmetic, code block newline, row sibling). `path: spike/docs-pagination-rebuild/REPORT.md` (commit `6ac7e49a2`), sections 1, 2 and 5.
- Typing at 4x on the 1,000-page book with paper None (no pagination): p50 293 ms, p95 1,123 ms. `path: spike/docs-pagination-rebuild/results/typing-none-1000.json` (commit `6ac7e49a2`); REPORT.md "Baseline".
- Page count depends on window width (144 at 1,280 px, 128 at 600 px) on main. `gh issue view 3308`, comment of 2026-12-30:
  > | 1280 px | 144 |
  > | 600 px | 128 |
  > `main` and the scale fix I'm preparing give the same result at each width, block for block.
- No open issue covers the per-key cost outside pagination. `gh api -X GET search/issues -f q='repo:WeGotWorkspace/wegotworkspace is:issue is:open Docs typing long document'` returns these, none of which is that work:
  > 3266 Docs: turn the document into Markdown when saving, not on every key press
  > 3311 Serialise a document once per save, not three times
  > 3308 Docs: incremental pagination, measure only changed and visible pages
  > 2446 Incremental collab saves and epoch compaction for Docs and Sheets

## Considered

- **Vendor the library and replace it step by step** — rejected. The part to replace is its core, the floats: they force a whole-document layout, cost about 140 ms per key of browser work, and rule out `content-visibility`. Nothing else in it is kept today (we override its header/footer, table CSS and inline styles, and patch its page count). The spike's report, section 6.
- **Keep the library and only batch the helper plugins** (`page-columns` in one pass, `page-rows` from data) — rejected as the end state: it saves about 40 ms per key of JS but leaves the float cost and the 246 forced layouts at open. Part of it (the batched column pass) is reused in chunk C.
- **Pages with CSS only** — rejected. CSS Paged Media (`@page`, `break-before`) applies to print only. CSS Regions is not supported in any current browser. Multi-column with one column per page needs `column-height` / `column-wrap` for pages stacked down the screen, which Safari and Firefox do not have; it cannot draw per-page chrome; it still needs a whole-document fragmentation pass per change (the same cost class as the floats) and rules out `content-visibility`; caret and selection across column boundaries in `contenteditable` are poorly tested. Print keeps using CSS, driven by the engine's list (chunk D).
- **Widgets between blocks only, never inside a paragraph** — rejected: it changes where paragraphs split (a whole paragraph would move to the next page), so breaks would no longer match the library or print. 1,405 of 1,439 spacers in the spike split a paragraph mid-text.
- **`content-visibility: auto` for off-screen pages now** — rejected for this work: without cached geometry the measuring pass is 30× to 240× slower and gives the wrong page count (spike section 4). It is a later step.
- **Browser scroll anchoring for remote edits** — rejected as the only mechanism: not on in Safari, and suppressed inside `contenteditable` changes in some cases. The engine corrects `scrollTop` itself (spec, Collab).

## Affected packages

- packages/apps
- root `package.json`, `patches/` (chunk E)
- tools/perf (bench harness)

## Dependencies

1. Spec PR (this folder) approved.
2. Chunk A (engine core + harness).
3. Chunk B (rendering) after A.
4. Chunk C (tables) after B: it moves row pushes onto the decoration B adds.
5. Chunk D (print) after C: print reads the complete list.
6. Chunk E (switch and removal) after D, with Wouter's review and Q2 answered.

## Open decisions

- [ ] **Q1 (Wouter, visible) — page count per window width.** Today a narrow window gives fewer pages (128 vs 144 on the 100-page book). Should the count stop varying, so screen always matches print? Not needed for parity: chunks A–E keep today's behaviour. A yes becomes its own Task after chunk E. Blocks no chunk.
- [ ] **Q2 (Wouter, scope) — the typing target.** p95 ≤ 100 ms at 4x on 1,000 pages cannot be met by pagination alone (None alone: p95 1,123 ms). Options: (a) file a separate Task for the non-pagination per-key cost and keep the 100 ms criterion on #3308 open until it lands; (b) move the 100 ms criterion to that Task and hold #3308 to "pagination adds ≤ 5 ms per key and A4 typing is within 10% of None". Blocks chunk E only (it decides whether E can close #3308).
- [ ] **Q3 (Wouter, visible) — justified text and headings.** A justified line right before a page break inside a paragraph stops justifying; headings can end a page on screen while print keeps them with the next line. Fix either? Not needed for parity. Blocks no chunk.

## Invariants

- With the flag at its default (`library`), Docs pages render exactly as on main: same library, same plugins, same CSS. A wrong change would ship the engine to everyone before parity. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-engine-flag.test.ts` assertion `defaults to the library`; `path: packages/apps/src/text-editor-core/src/text-editor-pagination.test.ts` (existing suite stays green).
- Pagination never changes the document, undo history or Yjs. A wrong change would save page spacers into Markdown or make undo step through them. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-engine.test.ts` assertion `never changes the document or history`.
- Incremental placement equals a full placement after any edit. A wrong early stop would leave a stale break after a later page. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-flow.test.ts` assertion `random edits: incremental equals full reflow`.
- Forced breaks follow today's rules (empty page after two in a row, no extra page at the end). Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-flow.test.ts` assertions `two forced breaks leave an empty page` and `forced break at the end adds no page`.
- Paper None loads no pagination code that measures. A wrong change would add layout reads to every key for None. Proof: `path: packages/apps/src/text-editor-core/src/text-editor-page-engine-flag.test.ts` assertion `no engine plugin for paper None`.
- Breaks match the library block for block on the seed books. Proof: `cmd: node tools/perf/page-engine/compare.mjs 100 500 1000` (diff 0, run per PR; needs the local seeded stack).
- The save path is untouched. Proof: `cmd: git diff --stat origin/main -- packages/apps/src/docs-core/src/collab/use-docs-collab-save.ts packages/apps/src/docs-core/src/collab/docs-collab-save-body.ts` is empty on every PR.
- After each chunk, main still works without the next one (flag default `library`). Proof: `cmd: pnpm run ci:local`.

## Chunks

### Chunk A: Engine core

- **id:** `engine-core`
- **Skill:** workspace, testing
- **Inputs:** placement model and tests from the spike — `path: packages/apps/src/text-editor-core/src/spike-page-flow/page-flow.ts` (spike commit `a44759bfe`); fit scale read — `path: packages/apps/src/text-editor-core/src/text-editor-fit-scale.ts:11`; single creation point — `path: packages/apps/src/text-editor-core/src/text-editor-extensions.ts:178`.
- **Done when:** `text-editor-page-flow.ts` (pure placement with forced-break rules ported from `page-break-fill`), `text-editor-page-measure.ts` (atoms per top-level block, cached by node and width, divided by the screen scale), `text-editor-page-engine.ts` (ProseMirror plugin: measure changed blocks in one read pass, reflow, state = break list and page count), the flag (`text-editor-page-engine-flag.ts`), and `tools/perf/page-engine/` (the spike harness: open/typing bench and block-on-page compare). With the flag on, the engine computes breaks on an unpaginated sheet and exposes them for the compare script; nothing is drawn yet. Compare shows 0 differing blocks as data on 100/500/1,000.
- **Verify with:** `pnpm --dir packages/apps exec vitest run src/text-editor-core/src/text-editor-page-` ; `node tools/perf/page-engine/compare.mjs 100 500 1000` ; `pnpm run ci:local`
- **Parallel with:** none

### Chunk B: Rendering

- **id:** `engine-render`
- **Skill:** workspace, apps-ui
- **Inputs:** decoration design and the three rendering gaps — spec "Rendering: decorations"; page chrome CSS — `path: packages/apps/src/text-editor-core/src/text-editor.css:561`; page count — `path: packages/apps/src/docs-core/src/use-docs-page-count.ts:20`.
- **Done when:** inline widgets and node decorations from the list, viewport-first writes with idle writes for the rest, page chrome from one repeating background, forced-break fill from data, page count from plugin state, scroll correction for edits above the viewport, writes deferred during IME composition. Rendered breaks match the library (compare after render) on the seed books at 1,280 and 600 px. Caret, arrows and selection across a split paragraph covered by e2e in Chromium, WebKit and Firefox.
- **Verify with:** vitest on the decoration builder; `pnpm --dir packages/apps exec playwright test e2e/docs-page-engine.spec.ts`; compare script with `RENDER=1`; `pnpm run ci:local`
- **Parallel with:** none

### Chunk C: Tables

- **id:** `engine-tables`
- **Skill:** workspace
- **Inputs:** column measuring — `path: packages/apps/src/text-editor-core/src/text-editor-page-columns.ts:127`; stacked rows — `path: packages/apps/src/text-editor-core/src/text-editor-page-rows.ts:42`; row margin rule — `path: packages/apps/src/text-editor-core/src/text-editor.css:607`.
- **Done when:** column widths for all changed tables in one write and one read pass; rows pushed by `--page-push` on the row; stacked rows decided from atoms taller than the content area, with no flip-flop. Compare 0 on the shapes document (70-row table, oversize row) and the seed books.
- **Verify with:** vitest on columns and stacking decisions; compare on the shapes document; `pnpm run ci:local`
- **Parallel with:** none

### Chunk D: Print

- **id:** `engine-print`
- **Skill:** workspace, testing
- **Inputs:** print frame copy — `path: packages/apps/src/text-editor-core/src/text-editor-print.ts:86`; print CSS — `path: packages/apps/src/text-editor-core/src/text-editor.css:1360`; print e2e — `path: packages/apps/e2e/docs-print.spec.ts:45`.
- **Done when:** with the flag on, the print copy turns every screen break into `break-before: page` at the same atom and drops screen spacers; printed PDF of the shapes document breaks on the same blocks as the screen; the print e2e passes with both flag values.
- **Verify with:** `pnpm --dir packages/apps exec playwright test e2e/docs-print.spec.ts`; PDF page comparison script in `tools/perf/page-engine/`; `pnpm run ci:local`
- **Parallel with:** none

### Chunk E: Switch and remove the library (Wouter reviews)

- **id:** `engine-switch`
- **Skill:** workspace
- **Inputs:** library and patch — `path: packages/apps/package.json:104`, `path: package.json:118`.
- **Done when:** the flag defaults to `engine`, then the flag, `tiptap-pagination-plus`, its patch, `.rm-*` CSS, `page-break-fill`, the old `page-rows` / `page-columns` wiring are removed; the root class is renamed. Before/after numbers for all sizes and both papers, compare 0. Q2 answered.
- **Verify with:** `pnpm run ci:local`; full e2e; compare script; bench table in the PR
- **Parallel with:** none

## Test plan

- [ ] Vitest: placement (line splits, whole boxes, oversize atoms, forced-break rules, early stop, random edits vs full reflow), measuring on a jsdom-free fake of rects, plugin never changes doc or history, flag defaults and None.
- [ ] e2e: caret and selection across a split paragraph, IME-safe typing, remote edit above the viewport keeps the reader still (two tabs, as `e2e/docs-page-break-two-tabs.spec.ts`), print.
- [ ] Bench per PR: open (editable, pages done) and typing p50/p95 at 1x/4x/6x, 100/500/1,000 pages, A4 and None; block-on-page diff.
- [ ] Stories: the existing pagination stories (`text-editor-pagination.stories.tsx`) with both flag values.

## Doc updates (only if user wants)

- `.agents/skills/workspace/collab-hooks.md`: one line on the page engine once the switch lands.
