# Sheets frontend — decisions (2026-11-28)

Built without questions; every choice below is open for review. The second pass
ports the integrated spike (`spike/sheets-integration`, `prototypes/ycsv`) behind
the Docs-like shell of the first pass.

## Naming (Wouter, 2026-11-28)

- UI copy: the app is **Sheets** (brand, like Docs), the document is a
  **spreadsheet** ("Untitled spreadsheet", "Rename spreadsheet"), a tab in it is a
  **sheet** ("Add sheet", "Sheet settings"). Never "workbook" / "worksheet" (Excel
  jargon) or "tab" in copy. Code keeps `Workbook` / `book` internally, as the spec.

## Shape

- **Shell = Docs shell.** `WorkspaceAppLayout` + `AppSidebar` + `ViewHeader` +
  `WorkspaceDetailFooter`, same paper and floating format bar. Left sidebar =
  sheet list, right panel = settings (frontmatter).
- **Accent:** `--workspace-icon-surface: var(--color-we-got-brat)`, the green of
  `assets/app-icons/sheets.svg`. `.sheets-workspace` is in the host lists of
  `workspace-color.css` / `workspace-derive.css` so tokens recompute.

## Ported from the spike (as-is unless noted)

- `ycsv/` (parse / serialise, + `time` type), `formula/`, `engine/`
  (in-thread and worker value sources), `collab/` (presence), `model/` (Yjs
  workbook: `sheets` map, `rowOrder`/`colOrder`, formulas stored in id form,
  file form on save, per-user `Y.UndoManager`, origin `"local"`).
- `grid/`: the spike grid with selection, editing, fill handle, formula
  autocomplete + signature help + coloured refs, clipboard (TSV + HTML),
  row/column ops, frozen rows, windowed rows and columns, touch variant B
  (range handles), cell or active-descendant focus model, multi-caret presence.
- `nanoid` 5 is not available (apps pins 3): `model/ids.ts` uses
  `crypto.getRandomValues` with the same alphabet.
- New deps: `yaml` (YCSV frontmatter) and `@formulajs/formulajs` (functions).

## Fitted to the suite

- **Context menu = suite `DropdownMenu`** opened at the pointer (hidden anchor
  button), shortcuts as `<kbd>` badges. `DropdownMenu` gained optional `open` /
  `modal`. The spike's long-press guard stays (a finger lift after long-press
  must not pick the item under it).
- **Autocomplete, signature help, width dialog stay custom**: they follow the
  caret inside the cell editor, which the suite popovers don't do.
- **Grid colours = suite tokens** (`--paper-sheet-bg`, `--scheme-selection`,
  divider, error text, popover); the spike's own light/dark themes are gone, so
  dark mode comes from the suite theme.
- The spike's formula bar / name box stay inside the grid; the footer shows the
  status (Sum / Average / Count) and the grid's own status line is hidden
  (`showStatus={false}`).

## Keys and the app story

- **One app story** (`Workspace/Default`): every grid key, formula assist, fill,
  clipboard, menus, plus a colleague ("Chris") walking around for remote carets.
- **Format keys live in the workspace**, not the grid: ⌘B, ⌘I, ⌘⇧L/E/R (align),
  ⌘⇧1/4/5 (number / currency / percent), Google Sheets' chords. The grid keeps
  its own map (navigation, edit, fill, rows, ⌥⇧P "where is everyone").
- **Shortcuts dialog** on ⌘/ (Ctrl+/) and a keyboard button in the header; one
  list in `sheets-shortcuts.ts` spelled per platform. There was no suite dialog
  for this, so it is Sheets-only for now; other apps could lift it.

## Model choices

- **Header switch (#2491)**: the spec's per-sheet `header: true|false` (§4.1) is
  "First row is column names" in Sheet settings, plus "Use row 1 as column names"
  (row 1's menu) and "Use column names as row 1" (column menu). The grid always
  draws a names row; with `header: false` it shows the letters. Switching moves
  the row between the names and the data in one undo step, and formulas keep
  their results (they name rows by id; a ref to the promoted row becomes a
  header ref, row 0, and row 1 with a formula is refused). Off goes back to
  letters, not the former names (Wouter, 2026-11-30; ycsv-spec §4.1). Opening
  a CSV, importing and a paste into an empty sheet say what was guessed, as a notice
  only; Sheet settings change it. In a `.csv`, a choice detection
  would not make again asks to save as `.ycsv` (CSV cannot store `header`).
  Freeze = none / first row / up to row N (data rows).
- **Number formats are per column** (YCSV keeps the type on `columns`), via the
  spec's Intl options (`minimumFractionDigits`, `currency`, `dateStyle`…).
  Bold / italic / align go to the column `style` when whole columns are
  selected, otherwise to cell overrides.
- **Cell overrides live doc-only** in sheet meta `_cellStyles` (`rowId:colId`).
  The file writer skips `_` keys, so they don't reach YCSV yet; mapping them to
  the spec's `cells` block comes with load/save. Exception: `wrap` is mapped
  (`model/cell-wrap-file.ts`): it is read and written as
  `cells.<address>.style.wrap` (§3.7); `wrap: false` on a cell turns a wrapped
  column off for that cell. Other override fields still stay doc-only.
- **Column reference rename is disabled** in the panel: `renameColumn` doesn't
  rewrite formulas yet (#2434).
- **Row numbers**: grid number = formula number. `aria-rowindextext` is used
  where supported (decision 14); error cells read "value, error name" so axe's
  label-content check passes.

## Tests

- Stories ported with representative play tests (type/Enter/undo, autocomplete,
  fill handle, copy/paste, context menu, 10k rows, two users, worker engine,
  workspace format bar / settings / sheet switch). Play tests dispatch real
  coordinates (the grid hit-tests `clientX/Y`); `MOD` = Meta on Mac.
- **Not ported**: the spike's Playwright e2e and its unit tests. They belong
  with the engine/model when those land on main as their own chunk.

## Not done

- No app registration (route, rail tile) — chunk #2442. Storybook has a
  temporary `sheets` route.
- No YCSV load/save to Drive, no server collab, track changes or comments.
- Wrap button shown but disabled (v1: wrap off). No sort/filter, no drag-reorder
  of sheets, no validation feedback in cells.
- Narrow layout: the settings panel has no mobile drawer yet.

## Constants, delete buttons, main area (2026-11-28)

- **Constants in the right panel.** The panel header has the suite's segmented switch
  (as Docs Open/Resolved, Calendar New/Responded): _Column_ | _Constants_. Constants shows
  the spreadsheet's `defs` and the active sheet's own `defs` (YCSV §3.2 sheet field, §3.5:
  sheet wins). Scalars are one field (number / true / false / text / `=formula`); a
  mapping is `key: label` per line; a list is one item per line. A value keeps its kind
  when edited. Names: bare identifiers, unique case-insensitively per scope; a hint shows
  when a column ref shadows a def (§3.4). Follow-up: renaming a def does not yet rewrite
  formulas that use it (column rename does, #2434); changing a value's kind is not offered.
- **Delete.** The sheet dialog's Delete is red text only (no wash at rest, wash on hover);
  the confirm button is a red text button with the danger wash. Both use the shared
  severity tokens; `.button--variant-ghost` comes after `.button--severity-danger` in
  button.css, so ghost + danger loses its red without a local colour (worth fixing in the
  primitive later).
- **Main area like Calendar.** No paper sheet: the grid uses the main surface, has an inset
  at the start only, and the scroller runs to the pane edge so the scrollbar is at the side.
- **Name: "Named values"** (superseded: see "Definitions" below). One user-facing name for YCSV `defs`: the panel switch, its
  title, buttons and the suggestion list ("Named value · 0.05", kind tag "name"). Not
  "constants" or "defs" (too technical). Code keeps `defs` / `constants` internally.
- **Freeze rows and columns (YCSV §3.8).** The spec stores `freeze: {rows, columns}` and the
  header row counts as a row. The app shows data rows under the always-visible header, so
  `freeze.rows = data rows + 1`; legacy `frozen_rows` is still read and dropped on write.
  Frozen columns are a sticky strip right of the row heads (one per row, plus a sticky
  overlay host per layer), so they stay without scroll jitter. Set from a format-bar
  dropdown (Freeze rows: 0 / 1 / Custom…, Freeze columns: 0 / 1 / Custom…); the button
  looks pressed while either is above 0. No longer in the sheet dialog.
- **Format bar dropdowns.** Every trigger that opens a menu shows the usual chevron
  (`FormatBarMenuButton`, shared). Percent is a column type, so the separate percent
  toggle is gone. Decimals is one regular dropdown: Auto / 1 / 2 /
  Custom…, then fewer / more; disabled unless the column is number, currency or percent.
- **Format bar, round two.** Every control has a tooltip (shared `FormatBarTooltip`;
  disabled ones hover through a wrapper). Alignment is one dropdown (Automatic / Left /
  Centre / Right); the trigger shows the cell's alignment now, type default included, and
  looks pressed when one is chosen. Wrap is not in the bar until the grid can grow rows
  (a `wrap` from the file is kept). "Delete" stays: it removes rows or columns; clearing
  contents is Backspace.
- **Fill, text colour, underline, border (§3.3.1).** Two regular dropdowns (No fill /
  Automatic, then six named colours; a hex from the file outside the palette shows as
  "Other (#…)"), plus Underline next to B / I and a Border toggle. Stored as static hex on
  the cell override or column style; a conditional `IF(...)` fill from the file is kept
  but not drawn yet. Colours are vars on the cell so the selection wash still wins. Fills
  are soft light colours; dark mode is not tuned yet.
- **Named values page.** Not in the right panel any more (too cramped): a "Spreadsheet"
  section under Sheets in the left sidebar opens a page in the main area on the Settings /
  Admin layout (page title, one section per scope: the spreadsheet, then each sheet, add
  button at the section's end). The right panel is column settings only again.
- **Fill picker, border colour.** Fill uses the shared `SwatchColorPicker` (calendar,
  projects, task lists), now with an optional "no colour" swatch; the swatches are the
  soft fill palette so text stays readable. Text colour uses the same picker (no colour =
  Automatic). Palettes follow spreadsheet convention: the light tints for fill and the dark
  shades for text, grey first, then red → purple; the no-colour swatch is a hairline ring
  with a thin diagonal. The border
  follows the text colour (`currentColor`); the spec only says the renderer picks the
  thickness. The text colour icon is an A without Lucide's underline (the colour bar is
  the underline).
- **"Definitions", spreadsheet-wide only.** Renamed from "Named values": it is what the
  spec calls `defs`, and still plain. New definitions are spreadsheet-wide only: one name
  means one thing in every sheet. Sheet-level defs (§3.4) from a file are kept, evaluated
  and shown in their own section with "Move to spreadsheet" (names the spreadsheet already
  has stay on the sheet); no add button there. The spec drops sheet-level defs (docs PR
  #2453): the engine and `SheetsBook.defs` use the file-wide defs only; a sheet's `defs`
  stays in the doc as an unknown field and only shows on the page to move it up.
- **Selection over fill.** The selection wash is a background-image over the cell fill
  (as other spreadsheets do), so a fill chosen for a selected range shows at once. Fill
  swatches are the "light 1" tints (clearly visible, dark text readable).
- **One colour grid for fill and text.** Both pickers show the same 8-column grid (as
  other spreadsheets): "no colour" + seven dark shades, then seven light tints + custom.
  `SwatchColorPicker` gained an optional `columns` grid layout for this.

## Definitions page: Values and Lists (2026-11-28)

Single values and lists are separate sections. Each list (a YAML sequence or a `key: label`
mapping) is a subsection of its own: an editable name, one row per item (key and label, or
one value), Add item and Delete list. Values and lists share one namespace, so a name is
checked against both.

## Column settings: quieter panel (2026-11-28)

The column name is the panel's heading, with its type as a Tag (the currency sign for a
currency column). Rows have no description lines any more: name, reference and required
explain themselves, allowed values and pattern show a placeholder. Groups are split by a
hairline under a small quiet caption, no section icons. The reference reads as code (mono,
a quiet `#`), read-only at full ink. Decimals "Automatic (2)" says what automatic gives,
currencies show their sign, number bounds sit right like numbers in the grid.

## Quiet formula bar (2026-11-28)

No boxes around the cell name and the contents. Both read as code (mono, like a reference in
column settings); the name and fx take the label tone. The fields keep a transparent 1px
border so the formula colour mirror stays under the typed text; a soft wash on hover and the
brand ring on focus still mark them as editable.

## Bigger rows and text (2026-11-28)

Rows 32 px with 14 px text on a mouse (was 28 / 13), 40 px with 16 px text on touch (was 36 /
15). 16 px on touch also keeps iOS from zooming into the editor. 40 rather than 44 on touch:
cells are a grid of adjacent targets, and 44 would cost a phone about a fifth of its visible
rows; pinch zoom is there for bigger. The formula bar fields follow the row height.
The column header follows: 34 px on a mouse, 42 px on touch (a step taller than a row, as
30 was over 28), with its captions as big as the cell text (14 px mouse, 16 px touch).
The formula bar row follows too: 32 px fields with 14 px text on a mouse, 40 px with 16 px on
touch (cell name, fx and contents). The keyboard dock keeps its 36 px fields in its 48 px band.

## Source view (2026-11-28)

A Source switch in the footer, as in Docs (one shared `SourceSwitch` in `ui/`, Docs uses it
too). It shows the spreadsheet as its YCSV file in the Docs source viewer, read only: editing
the text while others edit cells would fight the collab doc. As in Docs: source on the left,
the visual sheet on the right with the format bar as a band over it; a phone or portrait screen
shows the source alone. The text follows edits a beat behind typing (deferred). Page sizes in
the footer come later.

## Format bar: always the band (2026-11-28)

The Sheets format bar is the full-width band at every width (the Docs phone bar), in flow above
the grid, never the floating pill. Nothing floats over the grid any more, so the floating-chrome
inset is gone and the grid starts under the bar.

## Source: editable, like Docs (2026-11-28)

The YCSV source is editable. Typing changes a local draft; leaving the field applies it in one
transaction (one undo step) through `applySourceText`, which only writes what differs: a sheet
keeps its id by ref, a column by ref, a row by position, so cell styles (`_` meta keys) and
widths keep their place. Text that does not parse stays a draft with the problem and its line
under the source, with "Discard edits"; the grid does not change. While someone else is in the
spreadsheet the source is read only with a one-line note (a whole-file write would fight their
cell edits). Docs closes its source in that case; Sheets keeps it visible but read only, so
nobody loses their view.

## Formula bar: no fill at rest (2026-11-28)

The cell name and contents fields have no fill at rest, a very soft one on hover and a fill
plus the brand ring on focus. The bar has a little more room (14 px above and below the fields, wider gap) and space instead
of a line between it and the grid.

## Scrollbars cover only what scrolls (2026-11-28)

The column heads and frozen rows are sticky inside the scroller, so native scrollbars ran
beside them, and Firefox ignores scrollbar-track styling. The native bars are hidden and
`GridScrollbars` draws overlay bars over the body only: the vertical one starts under the heads
and frozen rows, the horizontal one right of the row heads and frozen columns. They follow the
scroller's own position through refs (the grid's scroll state moves in steps during a fling);
dragging the thumb or clicking the track scrolls the scroller, so wheel and keys stay native.

## Grid inset: padding, not margin (2026-11-28)

The grid lines up with the header's icons (sidebar toggle at the start, settings toggle at the
end): chrome padding plus half of a 40 px button minus its 14 px icon. The scroller runs to the
end and bottom edges of the pane, with only 8 px padding inside after the last column and row
(the full inset there was too much), so the scroll area and its bars reach the edges. The
formula bar ends 8 px from the edge too, so its field and the grid end together. At the start it stays an inset: the row heads are sticky
there, and padding would shift every hit-test and show cells left of the row heads. No frame
around the grid (Wouter: no border); the shared `--paper-sheet-radius` token (2 px, Docs' pages
use it) stays.

## Roomier cells on desktop (2026-11-28)

Desktop rows are 36 px (were 32), the column heads 38 px (were 34), and cell text has 12 px
either side (was 8) through `--sx-cell-pad-x`, which the editor and the column heads share, so
a head's text now sits right above its cells' text (it was 2 px off). Touch keeps 40 px rows and
8 px padding: on a phone width matters more than air.

## Add column and Add row in the grid (2026-11-28)

The simple way to grow a sheet: a quiet "+" right after the last column head (Add column) and
the same "+" under the last row number (Add row; icon only since 2026-11-30, with a tooltip
like Add column), beside Insert in the menus and the same commands. The new
column or row is selected; after Add row the grid scrolls to the end so the button stays in view
for the next one. The Add row button is sticky at the start when the sheet scrolls sideways.

`.sheets-workspace` set `overflow-x: hidden` on the shell's `.workspace-columns` box, beating
its deliberate `overflow: clip`: focusing the new column scrolled the whole app sideways onto
the offscreen settings panel. Now `clip`, as the shell intends.

## Autocomplete finds list items by their own key (2026-11-28)

Typing `=groen` offers `categorieën.groente` and inserts the whole path: a definition matches by
its whole dotted path or by a key further in. Whole-path matches come first. One `defEntries`
walk serves both the typed and the starter suggestions.

## Format band: no line under it (2026-11-28)

The full-width format bar (Sheets always, Docs below md) has no bottom border any more; the
outline wash is the edge. Changed once in the shared `format-bar-band` utility, so Docs follows.

## Validation shows in the grid (2026-11-28)

Column `validate` rules (spec §3.3.2: required, range with min/max/whole numbers, list, pattern)
are checked per cell by `validationProblem` (model/validate.ts). A cell that breaks a rule gets a
red corner, the reason as its tooltip and `aria-invalid`; the active cell's screen-reader details
say "Invalid: …". It marks, it does not block input (the spec leaves presentation to the
renderer). A `list` names an array, a mapping def (its keys) or a list def (its items); a range
formula list and sheet-level `validate` rules (with `at`) are not checked yet. Formula results
are checked too; an error result is the formula's problem, not a validation one.

The Add column / Add row buttons have the shared tooltip.

## Column settings: half and half, editable ref, Formatting group (2026-11-28)

Caption and control split 50/50 at md and up. No type tag next to the column heading (the
Type row says it). The reference is an editable mono field, without the `#` (showing it as a coloured ref
token was tried and reverted). It must be non-empty and unique on the sheet, compared
case-insensitively (§8.2, the sheet-ref rule); a draft that breaks that shows why and
goes back on blur. Formulas store `ref@rowId`, so `renameColumn` rewrites every formula
in the workbook that points at the column (same-sheet refs and `sheetId!ref@…` on other
sheets) in the same transaction: one undo step, nothing breaks. Not rewritten yet: a
`validate.list` range formula that names the column (it is kept in file form). Currency, decimals and
date/time styles sit in their own "Formatting" group, like "Validation"; text and yes/no
columns have no formatting options, so the group is not shown for them.

## Definitions page: quiet groups that edit in place (2026-11-28)

Rebuilt on Wouter's mockup with the parts we have (page header, ghost inputs, the
collection search field, the row "⋯" menu from the sidebar). No boxes or rules: one group
for values and one per list, each a header line (name, the formula form `=categorieën.[key]`,
a count, Add) over rows that edit in place. A row shows a wash on hover or focus and only
then its menu (Delete). The last row of each group adds an item on Enter, with the key made
from the label (`Vers fruit` → `vers_fruit`) unless typed; focus stays for the next one.
"N cells" counts cells that use a def (`model/def-usage.ts`): formulas that name it, and
dropdown picks in columns whose `validate.list` is that list; only while the page is open.
Not taken from the mockup: the coloured dots (defs have no
colour in the spec) search and the `/` shortcut (Wouter: no search here). Phone: count hidden, formula form hidden in the
header.
Refined the same day: Values and Lists are page sections with the Settings heading (serif,
add at the end: Add value, New list), so a list's name is one level down. Hairlines between
rows (the panel divider colour) instead of rounded hover blocks. The usage count is a Tag:
the warning wash when cells use it (Wouter: it should warn before a delete), the neutral chip when "Unused".
Then: the formula form (`=categorieën.[key]`) and the option count left the list header
(Wouter: noise). A list header is its name, Add option and the menu.
And no "Add option" button in a list header: the empty last row is how you add one.
Row and list menus use the vertical ⋮ (as in Admin) and are always visible, not on hover only.
Editing moved to dialogs (Wouter): rows read, and the ⋮ menu has Edit… (a dialog with
Save / Cancel, the record norm) and Delete… (a confirm that says how many cells use it).
New list asks for its name in the same dialog. A rename that cells use (a value, a list, an
option key, a plain-list value) then asks "Update N cells?": Update cells rewrites formulas,
`validate.list` and dropdown picks in one undo step (`model/def-rename.ts`), Keep as they are
leaves them (they show an error). The page scrolls in the whole pane (scrollbar at its edge);
the content keeps 56rem. Sidebar: the section is "Definitions", the item (and page title)
"Values & Lists". No "Add value" button either (Wouter): the empty last row adds a value.

## Wired into the suite: Drive files and live collab (2026-11-29)

Choices made while Wouter slept (UI and product: nothing pushed, all on this branch).

- **Sheets home is Docs home.** `DocsHomeWorkspace` takes a file kind (`lib/files/file-home-kind.ts`):
  extensions listed and opened, search categories, the extension "New" creates, the app name
  and settings in the sidebar, where list/grid is remembered. Docs keeps `DOCS_HOME_KIND`, so
  its behaviour is the same. Sheets lists `.ycsv` and `.csv`; "New spreadsheet" creates
  `Untitled.ycsv`. No Word/Excel/ODS/Numbers import (out of scope). Labels in `sheets-home-labels.ts`.
- **Route `/sheets`** (`?file=` / `?id=` like Docs, same resolver with a `route` option), rail,
  icon (brat green), PWA manifest/scope, push scope, SPA allowlist on the API.
- **Collab = the Docs engine with a `ycsv` document shape** (`lib/collab/collab-document-shape.ts`,
  spike 5's seam). The server stores the file text and the Yjs sidecar as for Docs; the sidecar
  of a spreadsheet is gzipped (`collab-sidecar-gzip.ts`, read either way). Server caps for
  `.ycsv`/`.csv` are 8 MB text and 8 MB sidecar; Docs keeps its caps.
- **Plain CSV stays CSV (spec §2.4).** A `.csv` keeps delimiter, line ends, quoting and its
  UTF-8 BOM (the shared loader keeps a BOM only for `.csv`/`.ycsv` paths, Docs reads as before).
  A `=` in a CSV is text, not a formula (Excel exports, CSV injection). The first YCSV-only
  change (formula, format, second sheet, setting) asks: Keep CSV (the change is undone) or
  Save as spreadsheet (a `.ycsv` copy next to it, opened). Not caught yet: renaming the sheet.
- **A `.ycsv` without frontmatter** is read as plain CSV too, and written back without frontmatter
  until a YCSV-only change. Writers always write `ycsv_version: 1` and `header` per sheet.
- **Formulas run in the Web Worker by default**; `?engine=main` keeps them on the main thread
  (for measuring). Engine, read cache and undo manager live as long as the component
  (`use-owned.ts`): React StrictMode's double mount in dev had terminated the worker, so
  formulas showed nothing.
- **Footer status like Docs**: connection phase and "Saving…" for a pending upload; no own
  "Saved" tag (it said Saved during the save delay).
- **Then built (Wouter asked, 2026-11-29):** see "Drive, Share, comments, offline" below.

Measured (vite dev, StrictMode, headless Chromium on this Mac; 25,000 rows × 10 columns,
50,000 formulas, one 25,000-step running total):

|                                         | worker     | main thread |
| --------------------------------------- | ---------- | ----------- |
| open → grid                             | 0.8–1.2 s  | 1.1–1.2 s   |
| open → all formula values               | 1.5–1.7 s  | 1.2 s       |
| longest main-thread block while opening | 260–440 ms | 620 ms      |
| edit → 25k-step recalc painted          | 165–180 ms | 200–210 ms  |
| longest block during that edit          | 84 ms      | 125–130 ms  |

The worker keeps the page responsive (shorter blocks) at the cost of values arriving later.
Cold first open of a 250k-cell `.csv` (seed from text): about 1.0 s. Windowed rows/columns
and incremental recalc were already in the frontend (spike 4); nothing to port.
Found, not changed: the engine reads a letter ref (`C1`) even when column C has a header
ref, and the writer then saves it as `qty1`; spec §4.2 says `C1` is not that column.

## Drive, Share, comments, offline (2026-11-29, Wouter asked)

- **Drive** opens `.ycsv` and `.csv` in Sheets (one opener picks the app by extension:
  `fileAppRouteForPath`). Drive's New menu has **New spreadsheet**: an empty `.ycsv`; Sheets
  opens an empty file as a new spreadsheet with the deterministic seed, so two people opening
  it at once build the same sheet. A Docs link to a spreadsheet goes on to Sheets.
- **Icons:** `.md`, `.markdown` and `.txt` show the Docs icon, `.ycsv` and `.csv` the Sheets
  icon, in Drive and on both homes (`fileAppIconFor`).
- **All Spreadsheets** (the way back home) is the sidebar's first row, as in Docs.
- **Share** sits in the header (icon + label, as Docs) and opens the Drive share dialog; it shows
  only to whoever may share the file. The server now counts `.ycsv`/`.csv` as collab documents
  (`CollabDocFormats`: `spreadsheet`), so a spreadsheet takes **Can comment** like a Doc.
- **Comments on cells** reuse Docs: the threads client (JMAP `ThreadEntry`, #3224), push + poll, and the
  review panel (cards, replies, reactions, resolve, Open/Resolved), without suggestions.
  A comment is pinned to a cell by its ids (sheet, row, column) in a `cellComments` map in the
  collab doc, so it moves with its cell, like presence. The map is not in the `.ycsv` text (the
  file stays spec-clean); it travels in the Yjs sidecar. If the sidecar is lost (outside edit),
  the thread stays, without its flag. One open comment per cell: commenting on a commented cell
  opens its card. Start one with the header button or ⌘⌥M / Ctrl+Alt+M. Commented cells get a
  corner flag in the comment colour of Docs, drawn by CSS on the grid's cell ids (no grid
  changes, the grid split lives on another branch). Writing needs Can comment; until the rights
  are in (and offline) there is no composer. Not yet: a phone drawer for the panel, a comment
  item in the cell menu, the open-count badge styling on the toggle.
- **Offline** is Docs' offline: IndexedDB per room, Drive's background download, the save of
  offline edits on reconnect. New: the offline layer asks for the document shape by extension
  (`provideCollabDocumentShape` in `provide-collab-content-codec.ts`, loaded on first use), so a
  spreadsheet downloaded by Drive is seeded as a workbook, offline reads return its file text,
  and offline edits are saved as YCSV from any tab. Before, a tab without Sheets loaded read a
  spreadsheet room as editor text, which could have saved an empty file. Creating a new
  spreadsheet while offline is not supported yet.
- **Server:** the files disk knows `.ycsv` as `text/csv`. finfo calls YCSV plain text and the
  extension map had no `ycsv`, so `files/content` (downloads, previews, offline sync) answered 404.

Tested in headless Chromium on the local stack: Share dialog with Can comment, a comment
by admin seen and answered by member, flag and card after reload, card click selects the cell,
an offline edit saved by a fresh Docs tab (the file has the edit, not empty), and a `.csv` that
Drive downloaded opened offline in Sheets. A reply reached the other person in about 12 s on
this stack (the relay answers 503 here, so it is the 4 s poll plus timing), as in Docs.

## `@ref` is this row, a bare ref the whole column (2026-11-29, Wouter decided)

ycsv-spec §8.2/§8.3, still v1 (no released file used the old meaning).

- **Forms:** `@prijs` this row; `prijs` the whole column, data rows only (the header is never
  in it); `prijs3` one cell; `prijs1:prijs10` a range; `@jan:@dec` a same-row range (a row
  total). `prijs:prijs` is still read and written back as `prijs`. Cross-sheet:
  `producten!@prijs` is the row at the same place there, `producten!prijs` its column.
- **Errors:** `@prijs3` is a syntax error (`@` never takes a row). `@` before a ref that ends
  in a digit must be quoted: `@'q1'`. A whole column where one value is expected (`=prijs`,
  `=prijs*2`, an IF condition) is `#VALUE`, no spill; the editor shows "Did you mean
  `@prijs`?" while typing and in the cell's details. `=SUM(prijs)` inside `prijs` is circular.
- **`$` on `@`:** `@$prijs` locks the column for fill right and paste; there is no row to lock.
  Chosen over dropping `$` on `@` refs so fill right can still keep a fixed column, as `$prijs`
  does for numbered refs.
- **Writer:** clicking a cell in the edited row inserts `@prijs`; a range in that row
  `@jan:@dec`; other rows keep their number. Autocomplete offers `@prijs` ("This row");
  inside a function call the whole column `prijs` comes first. Fill down keeps `@prijs`, fill
  right makes it `@aantal`. A row insert, delete or move rewrites no same-row formula.
- **Breaking for drafts:** a formula saved before today as `=prijs*aantal` (the old same-row
  meaning) now shows `#VALUE` with the hint. Only local test files had it.
- **Code:** the AST has `this` and ranges with `*` (all rows) and `@` (own row) ends; the
  engine turns `@` ends into the cell's own row id when it builds edges, so a same-row range
  is an ordinary one-row range. `SUM(prijs)` stays on the fast aggregate path.
- **XLSX** (built 2026-11-29, see below): spec Appendix C. Export `@prijs` → the A1 cell of the row,
  `prijs` → the A1 range over the data rows (not `B:B`). Import Excel `@col`/`[@col]` →
  `@ref`; any other `@` (implicit intersection) keeps the value with `source_formula` and is
  in the import report.
- **Error names:** the engine keeps its short codes (`#CYCLE`, `#VALUE`); a cell shows the
  spec's spelling (`#CIRC!`, `#VALUE!`, `#NAME?`, `#REF!`, `#DIV/0!`) via `errorText`.

## View rights, toasts with Undo, size warning (2026-11-29, Wouter asked)

- **View and comment shares are read-only**, locked while the rights load (as Docs). Every
  grid write path refuses with "You can view this spreadsheet, not edit it." (typing, paste,
  cut, fill, insert, delete, move, resize, freeze); the context menu keeps Copy; Add row,
  Add column and the fill handle are gone. Sheets cannot be added, edited, moved or deleted;
  column settings, rename and source editing are off; the definitions page is a disabled
  fieldset. The format bar keeps only the comment button (Docs' comment-only bar).
- **Toasts with Undo** (the suite's `useAppToast`) for delete rows/columns, clear (2+
  cells), paste, fill and delete sheet. The grid hands the message to the app instead of
  its live region (the toast is announced). Undo takes back exactly that step: after any
  later edit of mine, the toast's Undo does nothing, so it never undoes something else.
- **Size:** from 150,000 cells a notice says it may stop saving above about 250,000; from
  250,000 the notice is an error. Cells = rows × columns over all sheets.

## Import and export (#2443, #2444; 2026-11-29, Wouter: "ga dat maar bouwen")

- **Libraries:** exceljs 4.4.0 writes XLSX and reads XLSX (it gives freeze, validation,
  bold and notes without spike 11's raw-XML reader). SheetJS CE 0.20.3 from the SheetJS CDN
  tarball (npm `xlsx` 0.18.5 has known CVEs) reads ODS, Numbers and old `.xls`. Both load
  only in a worker that ends after one job.
- **Import** lives on the Sheets home: "New ▾ → Import xlsx, ODS or Numbers file", the
  same name-and-folder dialog as Docs' Word import, then the new `.ycsv` opens with its
  import report (shown once, in memory, as Docs). One file at a time.
- **What is kept:** values, formulas (A1 → column refs with the header offset; a range
  over every data row becomes the whole column, so new rows count; ranges past the data
  are clipped), cross-sheet refs, column types from number formats (date, datetime, time,
  percent, currency, number with decimals), widths, frozen rows/columns, list and
  number-range validation per column, bold for a whole column, named constants as `defs`,
  named ranges written out into the formulas. Duplicate headers become `omzet 2`; empty
  headers take the column letter. Empty rows keep their number.
- **What the report lists:** notes (Sheets has comments), bold in single cells (cell
  styles do not reach the file yet), merged cells (split, value in the first cell), hidden
  sheets (shown), links and mixed styles (plain text), error values and error literals,
  formulas that cannot be expressed (implicit intersection, structured refs, Google-only
  functions: value kept, original in `cells.<address>.source_formula`), and every formula
  whose Sheets result differs from the file's saved value (TODAY/NOW/RAND/OFFSET/INDIRECT
  are not compared). Numbers files come in as values only, with the hint to export as Excel.
- **Not yet:** flagging the mismatched cells in the grid until accepted (Appendix C asks for
  it; the report lists them once). CSV import stays the existing "open a .csv" path.
- **Limits:** 20 MB file, 250,000 cells (the editor's limit), 8 MiB of YCSV (the save cap).
- **Export** in the ⋮ menu: the whole spreadsheet as Excel; the open sheet as CSV with
  comma or with semicolon (Dutch Excel). XLSX formulas carry no cached values and the file
  asks for a full recalculation on load (Appendix C). Defs are written into the formulas as
  constants (Excel names cannot hold YCSV defs). CSV: values, canonical numbers, TRUE/FALSE,
  a BOM (Excel reads UTF-8 only with one), CRLF; a text value starting with `=`, `+`, `-`,
  `@`, tab or CR gets a leading `'` (formula injection), numbers do not.
- **Round trip:** `interop/libreoffice.test.ts` imports the spike 11 workbook, exports it,
  lets LibreOffice recalculate both, and compares every value (skipped without `soffice`).
- **Audit:** exceljs brings `uuid@8.3.2` (moderate advisory on v3/v5/v6 with a caller's
  buffer); exceljs only calls `v4()`, so it is not reachable. No override.
- **`&`** (spec §8.6) was missing from the parser; added (looser than `+`, tighter than `=`).

## Allowed values, cell dropdown, footer total, sorting (2026-11-29, Wouter asked)

- **Allowed values is a select**, not a text field: _Any value_, the lists and
  mappings in Values & Lists (a mapping allows its keys), or _Custom…_, which
  opens a dialog for comma-separated values. A list that was removed from
  Values & Lists still shows, with a note, so the select never lies.
- **A list-validated cell gets a dropdown** on the active cell (not on every
  cell: calmer, and the grid draws less). ⌥↓ / Alt+↓ opens it from the keyboard,
  in nav and in edit mode. Typing completes from the list: values that start
  with the text first, then values that contain it. Choosing a value saves the
  cell (Enter moves down, Tab right, a click stays).
- **One aggregate tag in the footer** instead of Sum, Average and Count side by
  side. Sum by default; its menu shows every value and picks Average, Min, Max
  or Count. The choice is this device's (`wgw.ui.sheets.aggregate`). A
  selection without numbers shows Count. Rows and columns always show.
- **Sorting is an edit, not a view** (Wouter: "niet puur een view"): it rewrites
  the row order in the file, so everyone sees it and row numbers in formulas
  mean the same rows for everyone. The spec says so in §13. Sort is on the cell and column menu (_Sort sheet A → Z / Z → A_, one
  column selected), sorts on the values people see (a formula by its result),
  keeps frozen rows on top, and shows a toast with Undo. Filtering stays a view.
- **The format bar's format menu follows the type** (Wouter, 2026-11-29): numbers
  and percent get decimals, currency gets the currency and decimals, date, time and
  date-time get their styles. Text and yes/no have nothing to format, so the menu is
  not there (no greyed-out decimals). The options are shared with column settings
  (`sheets-format-options.ts`).
- **Another sheet's ref in a formula** (`sheet1!B3`) is coloured as one ref in the
  editor and lights nothing up on this sheet; before, `sheet1` showed as an unknown
  name and `B3` lit up a cell on the wrong sheet.
- **You can see that a sheet is sorted** (Wouter: "we moeten wel ook kunnen zien
  dat er gesorteerd is"; he chose this option). The file records it per sheet as
  `sorted: {by: ref, order: asc|desc}` (§3.8): it describes the order the rows
  already have. The column header shows an A→Z or Z→A arrow for everyone, also
  after a reload, with `aria-sort`. When a row is added or a value changes so the
  rows are out of order, the arrow dims. The arrow is the suite list's (Drive,
  Docs: ↑ A to Z, ↓ Z to A, right after the name) and only shows the state;
  sorting is on the cell and column menu (Wouter: clicking the arrow to sort
  felt odd).
  Renaming the column renames `by`; deleting it or moving rows by hand drops the key.
- **Total rows stay at the bottom when sorting** (Wouter found `Totaal` jumping to
  the top with `#CIRC!`: `=SUM(Totaal1:Totaal5)` keeps its positions, so it counted
  itself). Trailing rows with a summing formula (a range, or SUM, AVERAGE, COUNT,
  MIN, MAX, …) are not sorted, like Excel's table total row; no setting needed. A
  sheet of nothing but formula rows sorts them all. Spec §3.8 says so.
- **CSV / TSV download through a dialog** (Wouter, 2026-11-29): one menu item opens
  `DelimitedDownloadDialog` (shared, `src/dialogs/src/`): separator (comma, semicolon,
  tab → `.tsv`), decimal mark, encoding (UTF-8 with BOM, the default, or UTF-8; Wouter: name the encoding, not "For Excel"). The separator starts at the
  file's own CSV dialect, else the language's (`;` where the decimal mark is `,`); the
  decimal mark follows it (point next to `,`). Numbers in text-typed columns stay as
  typed; raw CSV text (`1250,75`) goes out as stored. Only the current sheet; the
  dialog says so when there are more. The "Keep CSV" save path is separate.
- **Formula gaps from the Q1 sheet** (Wouter, 2026-11-29): formulajs stays the function
  library; `formula/functions.ts` adds what it lacks or gets wrong. `%` is postfix percent
  (`50%` = 0.5, binding tighter than `^` as in Excel; modulo only `MOD()`). A range over
  several columns reaches functions as rows, so `VLOOKUP` works on `id:korting`; one
  column stays a list. Own `XLOOKUP`, `XMATCH` (case-insensitive, match and search modes)
  and `HYPERLINK` (the label). `TEXT` with a date or time format is ours, number formats
  stay formulajs. Criteria functions (`SUMIFS`, `COUNTIF`, …) match `TRUE`/`FALSE` against
  boolean cells. Dates from functions are local days (`toISOString` put them a day early
  east of UTC). Since closed: see "Formula gaps, round two".
- **Dates are serials inside a formula** (Wouter, 2026-11-29, spec §7.6): a cell's ISO date,
  datetime or time text becomes its serial when a formula reads it (any column, as Excel
  reads typed dates), so dates subtract, compare and feed `MIN`/`MAX`. A result that is a
  date (a date function, a date cell, date ± days, `MIN`/`MAX`/`IF`/`XLOOKUP`/`INDEX` of
  dates) is stored as ISO text again, like a typed date cell; date − date is days. A
  serial in a date-typed column shows as its date.
- **Formula gaps, round two** (Wouter, 2026-11-29): a left-out argument (`XLOOKUP(a,b,c,,-1)`)
  takes the function's default; a left-out IF branch or IFERROR fallback is 0, as in Excel.
  `#N/A` and `#NUM` are errors of their own (NA(), `=#N/A`, a lookup that finds nothing,
  formulajs errors mapped by their Excel text). IFERROR, IFNA, ISERROR, ISERR and ISNA are
  ours: formulajs did not see our error values, so `IFERROR(1/0,…)` stayed #DIV/0.
  Precedence as spec §8.6: a sign binds tighter than `^` (`-2^2` = 4), `^` from the left
  (`2^3^2` = 64); `%` binds tighter than `^`, as Excel (§8.6 now says so too).
  Text compares case-insensitive but accent-sensitive (`"a"="A"`, `"é"<>"e"`); values of
  different types differ (`TRUE()<>"TRUE"`), a blank equals 0, FALSE and "".
- **Imported error values are formulas** (Wouter, 2026-11-29, spec §7.7): an error cell in an
  imported file becomes the formula that gives it, `=NA()` for `#N/A` and the literal for the
  others (`=#DIV/0!`); an error our formulas do not know (`#NULL!`, `#SPILL!`) becomes
  `=#VALUE!`. An error literal inside an imported formula stays in it, and goes out to XLSX
  as it is. Before, both came in as the text `'#N/A`.
- **Phone: the sidebar starts closed** (2026-11-29, found by `e2e/sheets-touch.spec.ts`): an
  opened spreadsheet starts with the sidebar closed where it is a drawer, as Docs does
  (`isSidebarOverlayViewport`); it covered the grid on a phone. Sheets home keeps it open,
  as Docs home does.
- **Live e2e** (2026-11-29): `sheets-app`, `sheets-collab` (three peers: the owner on two
  devices and a teammate), `sheets-grid-ops`, `sheets-touch` and `sheets-a11y` run in the
  live tier. Found and left open for Wouter: a file changed outside the app while it is
  open shows only on the next open (Docs does the same).
- **A new spreadsheet opens with one empty row** (Wouter, 2026-11-29): a sheet without rows
  gets one empty row when it opens with write rights, so there is a cell to type in. The
  file is not changed for it: an empty last row is not kept (§7.2), so `NEW_SPREADSHEET_TEXT`
  stays header-only. The grid also takes the keyboard when a spreadsheet opens (not on a
  phone: no keyboard nobody asked for), retrying while a closing dialog still holds focus.
- **The grid split under 800 lines** (Wouter, 2026-11-29): `SheetGrid` was one component of
  4416 lines. It is now a chain of hooks, each taking what the ones before it give:
  `use-grid-core` (state, geometry, undo, peers, focus) → `-editing` → `-edits` (writes,
  clipboard) → `-menu` → `-keyboard` → `-pointer` → `-viewport` → `-layout`, with the row in
  `grid-row.tsx`, shared types and constants in `grid-shared.ts` and the formula bar in
  `grid-formula-bar.tsx`. The code moved as it was; hook order and dependency lists are the
  same (refs and setters were added where the lint can no longer see they are stable).
  Downloads left `sheets-workspace.tsx` for `use-sheets-downloads.ts`.
  Then each of those hooks went under the hook-size limit (200 lines, 4 effects): every
  `use-grid-*` hook is a short chain of `…Part1`, `…Part2`, …, `…Tail` hooks, cut at
  statement boundaries, called in the same order (so React sees the same hooks). The first
  parts of core and layout live in `use-grid-core-state.ts` and `use-grid-layout-base.tsx`.
  Two statements were too long to cut: the context menu's items are now a plain builder,
  `grid-menu-items.ts`, and the touch long-press is its own callback, `onTouchLongPress`.
- **Nothing a file holds is lost on open and save** (review, 2026-11-30):
  - A `.csv` has its own collab shape, `csv` (the same roots and file text as `ycsv`). It
    seeds as plain CSV, so a first line `---` is a cell, not frontmatter. The Source view of
    a `.csv` parses the same way.
  - A header cell that differs from its column's ref becomes the column's `name`, so the
    header row is written back as it was read (this adds `name:` to the frontmatter). A
    `name` YAML reads as a number (`name: 2024`) is text.
  - The Source view gives an unnamed column its letter, as opening a file does (H6).
  - A single-sheet book is written in the short form only when no sheet key has the name of
    a book key; otherwise it keeps `sheets:`.
  - A `"` opens a quoted field only at the start of a field (RFC 4180), also where bodies
    are split at `---`: `5"` no longer swallows the next sheet.
  - A row of spaces is content, not an empty row (§7.2 drops only empty rows).
- **A `.csv` from before Sheets** (review, 2026-11-30): Docs edited `.csv` as text before.
  A room that has the editor fragment and none of the spreadsheet roots is read as editor
  text by the background save and the offline read (`shapeHolding`), so an offline edit
  from before the update is saved as written, not as an empty file. Sheets opening such a
  room reads the editor text (with an unsaved Docs edit) into the sheet (round 3).
- **The new-file template only for a new file** (review round 3, 2026-11-30): the template is
  seeded only when the server answered the text read and the file is empty
  (`serverTextEmpty` from the join), or when the file is not on the server yet. A slow or
  failed read, or an offline open, leaves the grid loading, so a save can never overwrite a
  file's rows with the template.
- **Limits against crafted files and formulas** (review round 3, 2026-11-30). Every limit
  sits above what a real file or Excel allows:
  - Opening builds at most `IMPORT_MAX_TEXT` cells (rows × width after padding, one budget
    for all sheets of a book). Every cell costs at least its delimiter's byte, so every file
    Sheets could save fits. A refused file shows "too large to open" and nothing saves. A refused file is an
    error, never the one-text-column fallback, which would rewrite it on save.
  - A saved Yjs state (gzip sidecar) inflates to at most 64 MiB (8 × the server's cap).
  - Formulas: the 11 formulajs functions that build arrays are left out (they were only ever
    `#VALUE`, now `#NAME`, and autocomplete no longer offers them). Text results are capped
    at 32,767 characters (Excel's cell limit); loop-driven arguments at 1,000,000.
  - Import: XLSX entries inflate against one 256 MiB budget (sizes found by inflating, not
    trusted from the zip); merges, data validations and filled ODS repeats are counted before
    SheetJS expands them; SheetJS reads at most 250,001 rows.
- **Public-link guests stay in Docs** (review round 3, 2026-11-30): the collab room refuses
  guests, so a guest opening a `.csv` or `.ycsv` gets the read-only text view in Docs, as on
  main, and Sheets is read-only for guests. Whether guests get a read-only grid instead is
  open.

## Links in cells (#2663, 2026-12-08)

- **Stored as text.** A link is a `=HYPERLINK("url","label")` formula or a plain URL; no new cell kind (YCSV §8.10).
- **Plain URLs are links automatically** (display only: the text is never rewritten). Only a cell whose whole text is `http(s):`, `mailto:` or `tel:` counts; `javascript:` and every other scheme stay text.
- **Opening:** a click on the already-active cell, Ctrl/⌘-click, or Ctrl/⌘+Enter; a first click only selects. New tab with `noopener`. Never while editing.
- **Insert link:** Ctrl/⌘+K opens the cell for editing with the `HYPERLINK` formula written (URL cell → address, other text → label).
- **Limit:** only literal addresses are links; `=HYPERLINK(A1,…)` shows its label as text.
- **Import** of xlsx/ods/xls links writes the formula (a plain URL when label = address); unsafe or in-file (`#Sheet!A1`) targets stay text and are reported.
- **Why a link did not open at first (2026-12-08):** the grid captures the pointer on its scroller, so a `click` never reaches a cell. Links are armed on pointerdown and opened on pointerup (`armLink` / `fireLink` in `grid/links.ts`); the cell menu also has "Open link". A story that dispatches `click` on the cell hides this: the regression story presses and releases through the grid's own handlers.
- **Export:** link cells (plain URL or `HYPERLINK` with a text address) are written as real XLSX hyperlinks (external relationship in the sheet's `.rels`, display text = label), so Numbers and Excel open them. Import reads them back (a plain URL when label = address).
