Source: #2430 (body-hash: 712fd717)
Goal: WeGotWorkspace/Product#164

# Sheets: live-collaborative spreadsheets on YCSV

Technical translation of Epic #2430. The design comes from eleven spikes and an integration slice (2026-11-26 / 27) and the decisions Wouter took on 2026-11-27. The build takes the ideas, not the spike branches: those are prototype code.

## Goal

A Sheets app in the suite that edits YCSV and CSV files live with others on the shared collab engine. One workbook holds several sheets. Formulas are evaluated incrementally in a Web Worker, and the windowed DOM grid holds a typical edit within one frame at ~250k cells. The grid works with a keyboard, a screen reader and touch. Files import from XLSX, ODS, CSV and Numbers with an import report, and export to XLSX and CSV.

## Sources

| What | Where |
|------|-------|
| Combined report: short answers, recommended architecture, spec and product decisions | `prototypes/ycsv/docs/sheets-spikes-report.md` on `spike/sheets` |
| Module boundaries, Yjs layout, worker replica, open integration gaps | `prototypes/ycsv/docs/integration-slice.md` on `spike/sheets-integration` |
| Yjs growth, epoch compaction (separate project #2446) | `prototypes/ycsv/docs/spike-10-yjs-growth.md` on `spike/yjs-growth` |
| Interop, conformance corpus, amended spec (Appendix B) | `prototypes/ycsv/docs/spike-11-interop.md`, `prototypes/ycsv/upstream/ycsv-spec-v1.md` on `spike/sheets-interop` |
| Original YCSV v1 spec | `packages/apps/docs/ycsv-spec-v1.md` on `feat/spreadsheet-core` (#179) |
| Committed YCSV spec (v1 with the 2026-11-27 decisions; `ycsv_version` stays 1) | [`docs/architecture/ycsv-spec.md`](../../../docs/architecture/ycsv-spec.md), from `prototypes/ycsv/upstream/ycsv-spec-v1-clean.md` on `spike/sheets-interop`; task #2432 |

## Non-goals

- Incremental collab saves and epoch compaction: suite project #2446. Sheets v1 ships on today's whole-state save with per-shape caps (decision 11).
- Awareness over the HTTP mailbox fallback: bug #2447 (also on Docs today).
- Sheets beyond ~250k cells. Sheets above ~250k cells go through #2446 (incremental saves and epoch compaction, under WeGotWorkspace/Product#153): its per-request cap plus a soft per-document cap that triggers compaction replace the hard caps that bind v1. Subdocuments for still larger sheets are untested and not planned.
- Charts, pivot tables, conditional formatting, macros, per-row height, wrapped text, ODS / Numbers export.
- An "overwritten by" marker for concurrent same-cell edits (decision 9).

## Affected packages

- `packages/apps`: `src/lib/collab` (engine lift, shape registry, gzip sidecar), new `src/sheets-core/` (file, model, formula, engine, collab, grid), Sheets app shell on the Docs home (`src/lib/files/file-home-kind.ts`, `src/docs-core/src/docs-home-*`), route `/sheets`, Drive routing, import dialog
- `packages/api`: collab file registry, per-shape save caps, `.csv` / `.ycsv` collab saves
- `docs/architecture/ycsv-spec.md`: the YCSV spec
- repo root: one collab file registry source shared by client and API

## App shell: Sheets home and the spreadsheet route

- **Sheets home is the Docs home.** One component, `DocsHomeWorkspace`, takes a file kind (`FileHomeKind` in `src/lib/files/file-home-kind.ts`): the extensions it lists and opens, the search categories it asks for, the extension "New" creates, the app id and name in the sidebar (settings, app switcher) and where list/grid is remembered. Docs passes `DOCS_HOME_KIND` (unchanged behaviour); Sheets passes `SHEETS_HOME_KIND`: lists `.ycsv` and `.csv`, "New spreadsheet" creates `Untitled.ycsv` (`ycsv_version: 1`, `header: true`, columns A–F, no rows). No Word, Excel, ODS or Numbers import from the home in this step (chunk N).
- **Route** `/sheets`, a spreadsheet at `/sheets?file=<path>` or `?id=<nodeId>`, resolved by the Docs route resolver with a `route` option. App id `sheets` in the rail and switcher, PWA manifest and scope, push scope `/sheets`, the API SPA allowlist and `PushScope` enum.
- **Engine choice:** formulas run in the Web Worker by default; `?engine=main` keeps them on the main thread for measuring. The engine, read cache and undo manager live as long as the workspace component and survive React StrictMode's double mount (`sheets-core/src/use-owned.ts`).
- **Status in the footer** as in Docs (connection phase, "Saving…" for a pending upload); no separate "Saved" tag.
- Naming in the UI: the app is "Sheets", a file is a "spreadsheet", a tab is a "sheet"; never "workbook", "worksheet" or "tab".

## Collab: the `ycsv` document shape on the shared engine

- The Docs collab engine runs a spreadsheet through a registered document shape (`src/lib/collab/collab-document-shape.ts`: `recognises`, `isEmpty`, `read`, `seed`, `compressSidecar`), the spike 5 seam. Sheets registers `ycsv` (`sheets-core/src/collab/register.ts`); the session is opened with `documentFormat: "text"` and `documentShape: "ycsv"`. `text-fields` keeps its own path, Docs markdown is the default.
- Saved as today for Docs: one framed PUT of the file text plus the Yjs state to `/api/v1/files/collaboration`; the server keeps the state as the sidecar `/.<file>.yjs`, opaque. A shape with `compressSidecar` sends the state gzipped (`src/lib/collab/collab-sidecar-gzip.ts`); every reader accepts gzipped and plain state.
- Every local gesture (origin `local`) and every undo/redo step schedules a save of `readYcsv(doc)`; remote updates do not.
- Outside writes use the shared Docs dialog; presence uses the shared presence chrome and awareness, with cell positions as ids.
- **Server caps:** a path ending in `.ycsv` or `.csv` may save up to 8 MiB text and 8 MiB Yjs state (`DocCollabDocumentService`); every other document keeps 2 MiB / 5 MiB. `CollabRoomPolicy::DOCUMENT_EXTENSIONS` includes `ycsv`. The file registry (#2445) will replace the extension check with the shape.
- **Byte order mark:** the shared loader keeps a UTF-8 BOM when the document path ends in `.csv` or `.ycsv` (`Response.text()` drops it); every other document reads as before.

## Plain CSV in Sheets (§2.4)

- A file without frontmatter (a `.csv`, or a `.ycsv` that has none yet) is read as plain CSV: the dialect (delimiter `,` `;` tab `|`, line ends, BOM) is detected and kept in the book under `_csv`, the header is detected (D1–D7) and stored as the sheet's `header`, and a cell starting with `=` or `'` is kept as text (stored with the §7.5 `'` prefix, written back without it).
- Writing back: the first sheet as CSV in the same dialect, values only, with minimal quoting. A file written that way (Excel, LibreOffice) comes back byte for byte apart from the edited cells; quotes a value does not need are dropped.
- The first YCSV-only change in a CSV — a formula, a column type or format, a style, a second sheet, a setting — asks: **Keep CSV** (that change is undone, one undo step) or **Save as spreadsheet** (a `.ycsv` copy with the change is written next to the CSV under a free name and opened; the CSV is left without it).
- Writers always write `ycsv_version: 1` and `header` per sheet, also for a spreadsheet first read from CSV.

## CSV / TSV download

- ⋮ → **Download as CSV or TSV…** opens a dialog (`DelimitedDownloadDialog` in `src/dialogs/src/`, shared by default) with inline rows: **Separator** (comma, semicolon, tab → `.tsv`), **Decimal mark** (point or comma), **For Excel** (UTF-8 BOM, on). Download / Cancel.
- The separator starts at the file's own (a spreadsheet opened from a `.csv`, `_csv` dialect), else the language's: `;` where the decimal mark is `,` (nl-NL), else `,`. The decimal mark follows the separator: point with `,`, the language's with `;` or tab.
- Only the current sheet goes in the file; with more sheets the dialog says so and the file name gets ` - <sheet>`. Values only (formulas as their result), CRLF, YCSV Appendix C. The plain-CSV save path ("Keep CSV") is separate and unchanged.

## Module boundaries (`packages/apps/src/sheets-core/src/`)

```
file/      YCSV v1.1 + CSV text ⇄ typed workbook value. Pure. Shared by the model and import/export.
model/     Yjs layout + pure ops. No React, no DOM.
  workbook.ts  root names, sheet parts, repair (read rule for every order)
  order.ts     resolveOrder, keeperIndex, moveIn, cleanup
  ops.ts       every gesture as one transaction, origin "local"; positions → ids inside
  view.ts      SheetView / Workbook: cached resolved order, invalidated on structure only
  refs.ts      id form ⇄ file form, sheet ids ⇄ sheet refs
  file.ts      YCSV text ⇄ doc, only through file/
formula/   tokenizer, parser, AST, eval, functions, locale notation. Pure; knows SheetScope, not Yjs.
engine/    WorkbookEngine (incremental), ValueSource, InThreadValues, WorkerValues, worker.ts
collab/    ycsv document shape (seed, read, recognise), presence payload, undo manager + guard
grid/      React. Reads a SheetView + ValueSource, calls ops. No Yjs imports except types.
  useSheetData, useGridWindow, useGridFocus, useCellEditor, useSelection, useTouch,
  useAnnouncer, useRemoteDigest, usePeers; GridRow, Overlay, ContextMenu, FormulaBar, WorkbookView
interop/   import (SheetJS CE) and export (exceljs), lazy-loaded, in a worker; import report
```

Rules (integration slice):

1. Ops take ids or positions and resolve positions to ids inside the transaction. A gesture never writes by index into Yjs.
2. One `UndoManager` per person per workbook, created by the workbook, not by a grid. Stack items carry the sheet tab and the selection.
3. The engine is behind `ValueSource`. The grid never knows whether values come from a worker.
4. Presence and selection are ids only (`sheetId`, `rowId`, `colId`). Positions are derived per render.
5. Test hooks are a typed `SheetHandle`, so specs never reach into Yjs roots.

## Yjs layout

```
sheets:     Y.Map<sheetId, Y.Map{
              ref, name?,
              rowOrder: Y.Array<rowId>,  rowData: Y.Map<rowId, Y.Map<colId, idFormText>>,
              colOrder: Y.Array<colId>,  colData: Y.Map<colId, Y.Map{ref, name, type, rest, width}>,
              meta:     Y.Map{frozen_rows, defs, cells, …} }>
sheetOrder: Y.Array<sheetId>
book:       Y.Map{ycsv_version, defs, …}
```

- Read rule on `sheetOrder`, `rowOrder`, `colOrder`: the first occurrence with data wins; `repair()` on save writes the rule back.
- Short column ids (`c` + base36, ≤ 4 chars), empty cells omitted, deterministic seed (hashed row ids, seed version).
- Formulas store sheet ids and column ids in id form; the file stores refs. Renaming a sheet or a column ref never touches a formula; deleting a sheet turns its refs into `#REF!`.

## Technical constraints

- **Format:** YCSV as committed in `docs/architecture/ycsv-spec.md` (`ycsv_version: 1`; a `.csv` holds no formulas, `=` is text there, §2.4). Row 1 = first data row, header = row 0 and unnumbered in the grid; grid number = formula number. Empty rows keep their number; no blank-line skipping. `header: true|false` explicit, detected for plain CSV. `---` splits sheets only outside quoted fields. A `.csv` stays CSV until a YCSV-only feature is used (then the editor asks). Writers emit block-style YAML.
- **References (2026-11-29, ycsv-spec §8.2):** `@prijs` is this row, a bare `prijs` the whole column (data rows; `prijs:prijs` still read, never written), `prijs3` one cell. The editor writes same-row picks and completions as `@prijs` (`@'q1'` when the ref ends in a digit); fill down keeps `@prijs`, fill right makes it `@aantal`, `@$prijs` locks the column. A whole column where one value is expected (`=prijs*2`) is `#VALUE!` with the hint "Did you mean `@prijs`?"; `=SUM(prijs)` inside `prijs` is circular. XLSX: `@prijs` ↔ the A1 cell of the row, `prijs` → the A1 range over the data rows; Excel's `@col`/`[@col]` → `@ref`, any other `@` → `source_formula` + import report (spec Appendix C).
- **Collab:** the shared engine moves to `src/lib/collab` with a document-shape registry before Sheets plugs in. One collab file registry replaces `DOCS_COLLAB_TEXT_EXTENSIONS` (client) and `CollabDocFormats` (API).
- **Size:** ~250k cells: gzip the Yjs sidecar and raise the text cap for the `ycsv` shape; Docs caps stay. Warn from ~150k cells. Beyond ~250k cells the route is #2446, not a further cap raise.
- **Performance:** row + column windowing reusing `workspace-list-window.ts`; the window moves in steps; memoised rows; incremental engine in a worker on a replica `Y.Doc`; save serialisation off the main thread. A typical edit paints within one frame (16.7 ms) at 25k × 10.
- **Accessibility:** roving focus on the active gridcell; the editor input exists only while editing; one column list for every row; active row and column always rendered; `aria-rowindex` / `aria-colindex` everywhere; one polite live region; decisions 12–14.
- **Touch (decision 5: variant B):** a finger on a cell or header always pans natively; tap selects, double-tap edits, long-press (500 ms) opens the menu; range handles are the only selection drag (start knob's hit box clipped to the cell side, as it overlaps row header 1); rows and columns move through the header menu; fill through the callout/menu; formula bar docked above the keyboard on phones; grid-only pinch zoom (0.6×–1.8×); stepped row window plus memoised rows. No hold-drag on headers in v1. A shared gesture helper in `src/lib` takes a hold time per surface (Calendar's 160 ms is unsafe on a grid).
- **Interop:** SheetJS CE 0.20.3 from the SheetJS CDN tarball (npm `xlsx` 0.18.5 has known CVEs); exceljs for XLSX export; parsers handle caller-supplied files (load the `security` skill).
- **File size:** no new source file over 800 lines; the spike grid (2,946 lines) is split into hooks before it lands.

## Decisions that shape behaviour

Product decisions 1–18 and the spec decisions are listed in #2430. Behaviour-shaping ones per module:

| Module | Decisions |
|--------|-----------|
| file | P2/P27, P22, P29, P30, P31, P32, P33, P34, P5, P6; 10 (duplicate headers) |
| model | 4 (frozen rows in the file), 6 (fixed row height, format room for per-row height), 10 |
| formula | P4, 2 (ref shifting), 16 (locale notation) |
| collab | 8, 9, 15 |
| grid | 1, 3, 5 (variant B), 7, 12, 13, 14 |
| interop | lossy import accepted, silent loss not (B.7 import report) |

## Edge cases

- A peer inserts a row while I type a ref in the open editor: the ref keeps pointing at the intended row (id-form draft, `EditBase`).
- A peer sorts while I type a range: reversed ranges are normalised (`SUM(ka6:ka1)` → `SUM(ka1:ka6)`).
- Undo of a row insert that a peer typed in, or of a move a peer overrode: skipped with "Can't undo: <name> …".
- Two peers add a column with the same name at the same time, or an import brings duplicate headers: the later column by column id is renamed to the first free number (`omzet 2`, then `omzet 3`), and its ref is the new header text (`'omzet 2'3`); no `omzet_2`, no frontmatter `columns.ref` for it (decision 10, K2 decided 2026-11-27, spec §4.4). A file written by another tool with duplicate headers still opens with those columns unnamed (letter fallback, warning; H5).
- Two peers edit the same cell: one value wins silently.
- A `.csv` with a `---` line inside a quoted cell: one sheet, the line is data.
- A `.csv` whose first row may or may not be a header: detection D1–D7, result recorded, user toggle.
- A `.numbers` file: values only, with a hint to export from Numbers as Excel.
- An imported formula whose result differs from the source app's cached value: listed in the import report and the cell flagged.
- A save above the per-shape cap: a clear message, never a silent drop.
- An outside write (WebDAV) while the sheet is open: the shared outside-write dialog.
- A deleted sheet: refs to it become `#REF!`. A circular reference: `#CIRC!` on the cells of the cycle only.
- A row inserted, deleted or moved between same-row formulas: no other formula changes, because `=@prijs*@aantal` is the same text in every row (test `sheets-core/src/formula/at-refs.test.ts`).
- A `.csv` whose sheet is renamed: not caught as a YCSV-only change yet (the CSV keeps no sheet name, so the name is lost on reopen).
- A formula with a letter ref (`C1`) in a sheet whose column C has a header ref: spec §4.2 says `C1` is not that column; the engine still reads it as column C and the writer saves it as the header ref. To be fixed in chunk F.
- A `.csv` opened from Drive: Drive still opens `.csv` in Docs until chunk M routes it to Sheets.

