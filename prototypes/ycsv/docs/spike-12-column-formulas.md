# Spike 12 — column formulas

Branch `spike/sheets-colformula` (cut from `spike/sheets-integration`), 2026-11-29. Prototype only; nothing here goes to main.

**Question.** Should YCSV v1.1 get one formula per column, written once in the frontmatter (`columns[].formula: =prijs*aantal`, cells empty), like Excel's calculated columns? How should it work, and what does it buy in performance?

**Answer in one paragraph.** Yes, as v1.1, with a version bump (`ycsv_version: 2` for files that use it). It works cleanly in the model, the engine, the grid, the file and XLSX. The real gains are **memory and size**: the engine needs 4–5× less memory, the Yjs sidecar is 37–49% smaller (18–34% gzipped), the file 2.2–2.9× smaller, and changing a column's formula is one write instead of one per row (no main-thread freeze). Edit and insert latency do not change: they were already a few milliseconds. The **git diff** gain is real against row-numbered formulas (25,000 changed lines → 2 at 50k rows), but bare same-row refs (`=aantal*prijs`, already v1 §8.2) give the same 2-line diff without any new format. That part can ship in v1 as an editor change.

## Numbers

The fixture (`src/scale/colformula-data.ts`) has 5 columns: product, aantal, prijs, `totaal = aantal × prijs`, `incl = totaal × (1 + btw)`, and one total row (`=SUM(totaal1:totaalN)`). 50k rows = 250k cells. The same sheet is stored three ways, so only formula storage differs:

- **num:** per-cell with row numbers, `=aantal7*prijs7`. This is what pointing, fill and import write today.
- **bare:** per-cell with bare same-row refs, `=aantal*prijs` (v1 §8.2).
- **col:** one column formula in the frontmatter, with empty cells.

Every figure is a median of 3 runs on this Mac (Apple M5 Pro, 24 GB).

### Browser: engine in a worker (headless Chromium 158, `bench/run-headless.mjs`), ms

| rows | variant | open (parse → Yjs) | engine build | of which graph | of which eval | time to values | edit 1 input | insert row | column edit (main-thread write) | serialize |
|---|---|---|---|---|---|---|---|---|---|---|
| 10k | num | 48 | 90 | 43 | 31 | 148 | 0.2 | 4.5 | 74 (11.6) | 19 |
| 10k | bare | 42 | 57 | 18 | 26 | 106 | 0.2 | 4.3 | 64 (7.3) | 13 |
| 10k | **col** | **23** | **40** | **2.2** | 27 | **85** | 0.2 | 3.8 | **45 (0.1)** | **3.0** |
| 50k | num | 192 | 334 | 142 | 139 | 536 | 0.4 | 22.1 | 432 (61) | 89 |
| 50k | bare | 150 | 254 | 71 | 131 | 433 | 0.2 | 19.3 | 340 (50) | 60 |
| 50k | **col** | **88** | 338 | **5.1** | 265 | 527 | 0.3 | 20.3 | **280 (0.1)** | **21** |
| 200k | num | 787 | 1784 | 713 | 749 | 2700 | 0.5 | 85 | 1992 (257) | 357 |
| 200k | bare | 585 | 1376 | 358 | 666 | 2115 | 0.5 | 85 | 1782 (238) | 239 |
| 200k | **col** | **334** | **1100** | **12** | 783 | **1713** | 0.4 | 81 | **1286 (0.1)** | **79** |

The columns:

- **Time to values:** open plus the worker's build, until the first values are back.
- **Column edit:** change the formula of `totaal` for every row, then wait for recalculation. The figure in brackets is the synchronous Yjs write on the main thread, the part that freezes the UI.

How to read the table:

- **Edit and insert latency are the same for all three forms.**
- **Open is about 2× faster for col**, because there is less CSV text and fewer Yjs entries.
- **The graph is 30–60× cheaper for col.**
- **Eval is slower for col**, because it builds precedent keys while it evaluates. At 50k that cancels the graph gain, so the build is a wash. At 200k col still wins overall: time to values is 19–37% lower.
- **Serialize is 3–4.5× faster for col**, because there are fewer cells to write. A Node check confirms the pane outlier: at 50k, num 101 ms, bare 61 ms, col 23 ms.

The **built-in browser pane** (`results/spike-12/pane.json`, `python3 bench/summarize.py pane`) points the same way at every size, but it is 5–7× slower and noisy, because the pane was hidden (a background page). One difference: at 200k, eval for col was 4.5 s against 2.5 s for the per-cell forms. In the pane, the main-thread write for a column edit was 491–506 ms at 50k for the per-cell forms and 0.3 ms for col.

### Memory (Node 26, V8 heap with `--expose-gc`, `tests/colformula-node.bench.test.ts`), MB

| rows | Yjs doc num / bare / **col** | engine num / bare / **col** | graph entries (precedents / dependents) |
|---|---|---|---|
| 10k | 26 / 23 / **15** | 26.4 / 22.0 / **5.7** | 20k / 30k vs **0 / 0** |
| 50k | 130 / 116 / **75** | 130 / 109 / **26** | 100k / 150k vs **0 / 0** |
| 200k | 520 / 461 / **300** | 520 / 435 / **104** | 400k / 600k vs **0 / 0** |

### Sizes

| rows | file num / bare / **col** | file gz | Yjs v1 | Yjs v1 gz | Yjs v2 gz |
|---|---|---|---|---|---|
| 10k | 618 / 504 / **231** KiB | 149 / 77 / **70** KiB | 2.01 / 1.63 / **1.02** MiB | 481 / 389 / **319** KiB | 429 / 278 / **265** KiB |
| 50k | 3.14 / 2.46 / **1.13** MiB | 747 / 383 / **345** KiB | 10.08 / 8.22 / **5.17** MiB | 2.35 / 1.89 / **1.55** MiB | 2.08 / 1.34 / **1.27** MiB |
| 200k | 12.96 / 9.84 / **4.50** MiB | 2.92 / 1.49 / **1.34** MiB | 40.34 / 32.91 / **20.70** MiB | 9.38 / 7.58 / **6.21** MiB | 8.36 / 5.38 / **5.11** MiB |

Compared with num and bare:

- **File:** 2.2–2.9× smaller.
- **Yjs v1:** 37–49% smaller raw and 18–34% smaller gzipped.
- **Yjs v2 gzipped:** only 5% smaller than bare, because v2 already compresses repeated strings well.

### Git diff for "insert a row in the middle"

| rows | num | bare | col |
|---|---|---|---|
| 50k | +25,002 / −25,001 lines (3.38 MB patch) | +2 / −1 (859 B) | +2 / −1 (493 B) |
| 200k | +100,002 / −100,001 | +2 / −1 | +2 / −1 |

The row numbers in `num` shift in every formula below the new row. Bare refs remove that problem without any format change.

## What was built

| Where | What |
|---|---|
| `src/sheets-core/engine/engine.ts` | Column formulas in the incremental engine: one parse and one set of edges per **column**, not per cell. Same-row deps (`sameRowColDeps`), fixed-cell deps (`colAbsDeps`), ranges (column marker as range owner), `OFFSET` deps (`offsetOwnersByCol`), empty-row tracking (`filled`). Computed cells have no `precedents`/`dependents`/`cellAst` entries. |
| `src/ycsv-formula/{graph,eval}.ts` | `OFFSET(col, n, 0)` with a bare ref and a constant `n` (the "previous row" form), as a dependency and in evaluation. |
| `src/sheets-core/model/file.ts` | `columns[].formula` ↔ `colData[colId].formula` (id form). Round-trips byte for byte. |
| `src/sheets-core/model/view.ts` | `rawById` returns the column formula for computed cells (so the grid, fill, copy and the formula bar see it); `columnFormula`, `isOverride`. |
| `src/sheets-core/model/ops.ts` | `writeCells` rules for formula columns (below). |
| `src/sheets-core/model/colformula.ts` | `toRowIndependent`, `detectColumnFormula`, `setColumnFormula`, `applyCellToColumn`, `columnFormulaToCells`, `cellsToColumnFormula`, `resetToColumnFormula`. |
| `src/ycsv-ux/SheetGrid.tsx` (+css) | ƒ on the header of a formula column, a corner mark on exceptions, the "Use for whole column / Keep as exception" bar after typing a different formula, context-menu items. Story `Spike 6/Cell UX/Column Formulas`. |
| `src/sheets-core/interop/xlsx-colformula.ts` | XLSX export (per-cell A1 formulas + cached values, or an Excel table with `calculatedColumnFormula`), XLSX import + detection. |
| `bench/` | The browser bench page (worker engine, one config per page load), headless runner, summary script. |
| `tests/colformula*.ts`, `e2e/12-colformula.spec.ts` | Unit, fuzz, XLSX + LibreOffice, Node bench, Playwright. |

The engine and harness came in with the integration slice (spike 4's engine, ported to the workbook layout), so nothing had to be merged from `spike/sheets-perf`.

## How it works

### File

```yaml
columns:
  - ref: totaal
    type: number
    formula: =aantal*prijs
```

The cells of `totaal` are empty in the CSV. An empty CSV cell in a formula column means "computed". Anything else in the cell is an **exception**.

### Yjs

```
colData[colId] = Y.Map{ ref, type, …, formula: "=aantal*prijs" }   ← one string per column
rowData[rowId] = Y.Map{ colId → text }                               ← computed cells: no entry
```

- An exception is an ordinary cell entry in its row's map. It therefore lives and moves with the row by row id: sort, move, cut/paste, concurrent edits all behave as for any cell. Nothing new in the merge rules.
- A **deliberate blank** is the cell text `'`: spec §7.5's empty text. No new syntax, and a v1 reader sees an empty text.
- The column formula is one Yjs key. Two people changing it at once: last writer wins for the whole formula, the same as two people typing into one cell.

### Exceptions

| User action | Stored | Value |
|---|---|---|
| Nothing (cell empty, row has data) | nothing | column formula |
| Row fully empty (§7.2) | nothing | blank — separators stay clean, a new row computes once something is typed |
| Types a value (`5`) | `5` | 5 (exception, corner mark) |
| Types another formula (`=SUM(…)`, total row) | that formula | its result (exception) + bar: *Use for whole column / Keep as exception* |
| Types the column formula itself | entry removed | computed again |
| Delete on a computed cell | `'` | blank (exception) |
| Delete on an exception | entry removed | computed again |
| Menu: *Reset to column formula* | entry removed | computed again |

Delete on a computed cell is the one asymmetric rule. Excel does the same (the cell becomes an inconsistent blank). The alternative, Delete does nothing on a computed cell, is simpler but leaves no way to blank one cell except typing `'`. This is a product decision, listed under open questions.

Proven by tests (`tests/colformula.test.ts`, 14 cases, and a fuzz of 500 runs × 25 random ops — input edits, insert/delete/move/sort rows, set/clear exceptions, column formula ↔ per-cell — where the incremental engine equals a fresh build **and** equals the same sheet with the formula written into every cell):

- exceptions survive insert, move, sort and delete of rows;
- **fill** down from a computed cell into its own column writes the column formula, which `writeCells` turns into "computed" — nothing stored; filling an exception shifts it as usual;
- **paste** follows the same rule (the clipboard carries the effective text);
- a row move or sort carries its exceptions; `OFFSET` follows the new order.

### Editing

- **Typing a formula into one cell of a formula column** makes it an exception at once (no modal), and a small bar offers Excel's choice: *Use for whole column* or *Keep as exception*. *Use for whole column* turns the typed formula into the column formula: own-row refs become bare (`=aantal3*prijs3*2` → `=aantal*prijs*2`), cells that already give that formula are emptied, typed **values** stay exceptions (the bar reports how many). Excel overwrites everything; we keep values because a total row or a hand-typed correction is exactly what exceptions are for.
- **Per-cell → column formula** (column menu *Use as column formula (N of M rows)*, also the import path): `detectColumnFormula` makes every row's formula row-independent and takes the most common one if it covers ≥ 90% of the non-empty rows. Rows that differ stay exceptions; a blank cell in a non-empty row becomes `'`. **No value changes** (tested: values and file identical after per-cell → column → per-cell).
- **Column formula → per-cell** (*Convert to per-cell formulas*): writes the formula, bare, into every computed cell; `'` becomes a plain blank.
- The formula bar shows the column formula on a computed cell. The header shows ƒ with the formula as its title.

Covered by `e2e/12-colformula.spec.ts` (4 tests on the story: computed cells and marks, typing into the empty row, the bar's *Use for whole column*, Delete twice).

### Edge cases

| Case | Decision | Why |
|---|---|---|
| Empty rows (§7.2) | blank in a formula column | §7.2 says an empty row has no data meaning. Excel shows `0`; a column of `€ 0,00` in separator rows is noise. The engine tracks "row has any stored cell" per row, so it is O(1). |
| Header row | never computed | It is row 0, names, not data. |
| Previous row | `OFFSET(saldo,-1,0)` | Excel's own form (Excel tables do the same), exports unchanged. A new syntax (`saldo[-1]`) would need its own export rule. Row 1 needs an exception (`=bedrag`) or `IFERROR(OFFSET(saldo,-1,0),0)+bedrag`; both work (the story's `saldo` column uses IFERROR). The engine resolves OFFSET against the current order and re-evaluates OFFSET owners after a structural change. |
| Cross-sheet refs | allowed with a row or range (`prijzen!product1:prijs20`); bare `p!prijs` stays `#SYNTAX` | Same as cell formulas (§11.1). "Same row on another sheet" has no meaning. |
| `$` and fill | `$` has no effect inside a column formula (every row uses the same text). When *Use for whole column* converts a typed formula, `$`-locked rows stay row-numbered; only own-row relative refs become bare. | Matches what the user typed. |
| Frozen rows | no interaction | Frozen rows are rows; a frozen summary row on top is an exception like the total row at the bottom. |
| Validation | applies to exceptions only; `required` on a formula column is ignored with a warning | A computed value is not input. |
| Column rename | not changed by this spike | Formulas still store column refs (integration slice's open issue); a column formula is one more formula to rewrite. |

### Interop (XLSX)

- **Export, per cell** (default): every computed cell gets its A1 formula (`=B2*C2`, `=D2*(1+BTW)`) and the engine's cached value; empty rows and `'` cells stay empty; exceptions are written as they are (`=SUM(D2:D6)`). Defs become workbook defined names on a hidden `_defs` sheet.
- **Export, Excel table:** the same cells inside a table whose column carries `<calculatedColumnFormula>Tabel1[[#This Row],[aantal]]*…</calculatedColumnFormula>`, which is how Excel stores a calculated column. **exceljs cannot write this** (no API) and **crashes reading it** (`table-xform.js`, `filterButton` of undefined). The prototype patches the table XML after writing and strips the element before reading.
- **LibreOffice** (headless, this Mac) opens both files and, **without cached values**, recalculates every cell to the engine's values (test `colformula-xlsx`). With cached values LibreOffice shows the cache and does not recalculate, so only the no-cache run proves the formulas.
- **Import:** A1 → YCSV with row numbers, then `detectColumnFormula`. A column of `=B2*C2`, `=B3*C3`, … is offered as `=aantal*prijs`; the SUM row and a blank become exceptions. An Excel table's calculated columns are read from the table XML and reported as hints.
- **Not verified:** that Microsoft Excel (not installed here) accepts the patched table and extends the formula to new rows; Numbers.

## Recommendation

**Do it, as v1.1 — and take the cheap half now.**

1. **Now (v1, no format change):** the editor writes **bare same-row refs** in cell formulas whenever a ref points at the formula's own row (`=aantal*prijs`, not `=aantal3*prijs3`), on typing, pointing, fill and import. That alone gives the 2-line git diff and most of the readability. It is an editor rule, not a spec change (Appendix B already allows it; the proposal makes it a writer recommendation).
2. **v1.1:** column formulas as specified in `docs/ycsv-v1.1-column-formulas-proposal.md`, with `ycsv_version: 2` on files that use them.

Reasons for v1.1 (from the numbers):

- **Memory:** the worker engine is 4–5× smaller (26 vs 109–130 MB at 50k rows; 104 vs 435–520 MB at 200k). The worker holds a replica doc plus the engine, so this decides how big a sheet a phone can open.
- **Sidecar size:** Yjs v1 37–49% smaller raw and 18–34% smaller gzipped (v2 gzipped only 5% under bare). That is the margin under `MAX_YJS_BYTES`.
- **Column-wide changes:** changing a column's formula is one Yjs write (< 1 ms on the main thread) instead of one per row (50–60 ms main-thread write at 50k headless, ~500 ms in the pane, 240–260 ms at 200k headless; plus the worker's recalculation in both cases).
- **Readability:** the formula is visible once, in the frontmatter, with its exceptions plainly visible as non-empty cells.

Reasons it is not v1:

- **Compatibility:** a v1 reader shows computed cells as blank, silently (§14 says ignore unknown fields). Needs the version bump, and every reader (our Docs preview, the CLI validator, plain-CSV export) must implement §8.11 before files use it.
- **A second engine path:** the engine now has per-cell and per-column dependencies. The fuzz covers the combination, but it is real complexity.
- **New user concept:** exceptions, the corner mark, the bar, and Delete-makes-a-blank all need product decisions and UI review.
- **The open performance gap is elsewhere:** edit latency and insert latency are equal for all three forms; time to values is a wash at 50k and 19–37% better at 200k, because evaluation itself still visits every cell (and is slower per cell for col today).

## Open questions (product)

1. **Delete on a computed cell:** a deliberate blank (prototype, Excel) or nothing?
2. **Empty rows:** blank in a formula column (prototype, follows §7.2) or Excel's `0`?
3. **Use for whole column:** keep typed values as exceptions (prototype) or overwrite everything (Excel)?
4. **Version:** `ycsv_version: 2` for files with column formulas, or name it 1.1 and accept the version integer change anyway?
5. **Bare same-row refs as the editor's default** for cell formulas in v1 (recommended): it changes what users see in the formula bar (`=aantal*prijs` instead of `=aantal3*prijs3`) when they point at a cell in the same row.

## Not verified / limits

- **Browser numbers are noisy.** The pane was hidden while it ran (background page, other sessions on the machine). The headless run is the steadier source; the pane run confirms the direction. One machine, no throttled phone profile.
- **Memory is measured in Node (V8 heap with `--expose-gc`),** not in the browser: the pane's Chromium has no `performance.measureUserAgentSpecificMemory`, even cross-origin isolated. Same engine code, same V8, but not the worker's own number.
- **Excel itself** was not available: the table export with `calculatedColumnFormula` is checked against the OOXML shape and LibreOffice, not Excel.
- **IFERROR** did not catch the prototype's string errors (`#REF`) via formulajs; `eval.ts` now handles IFERROR itself (`tests/colformula-iferror.test.ts`). That fix also changes IFERROR for ordinary cells in the prototype.
- **Changing a column formula rebuilds the whole engine** (structure change). Fine at these sizes, but it is why "column edit" is not faster in the worker for the column form; a targeted re-evaluation of one column is straightforward and not done.
- **No column-at-a-time evaluation.** The engine still walks cells one by one (DFS). Evaluating a column formula as a tight loop over the column is the remaining big speed-up for open; not tried.
- **Collab** of column formulas (two peers, real session) was not run end to end; the Yjs shape is one key per column plus ordinary cells, so spike 5/9's merge results carry over, but that is reasoning, not a test.
- **Grid UI** is minimal (bar, mark, menu items), not designed. Keyboard access to the bar and the announcement text are not reviewed.
- **Multi-sheet XLSX** export/import of column formulas: single sheet only.
