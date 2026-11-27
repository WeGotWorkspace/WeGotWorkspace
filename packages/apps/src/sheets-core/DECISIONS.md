# Sheets frontend — decisions (first pass, 2026-11-27)

Built overnight without questions; every choice below is open for review.

## Shape

- **Shell = Docs shell.** `WorkspaceAppLayout` + `AppSidebar` + `ViewHeader` +
  `WorkspaceDetailFooter`, same paper (`paper-sheet`) and floating format bar.
  Left sidebar = sheet list, right panel = settings (frontmatter).
- **Accent:** `--workspace-icon-surface: var(--color-we-got-brat)`, the green of
  `assets/app-icons/sheets.svg`. `.sheets-workspace` is added to the host lists
  in `workspace-color.css` / `workspace-derive.css` so tokens recompute.
- **Data:** `SheetsWorkbookSource` interface + `createMemoryWorkbookSource`.
  No server, collab or Drive. The YCSV parser/serialiser is not here; the model
  mirrors the spec (header row 0, data rows from 1, `freeze.rows` counts the
  header, percent stored as a fraction, `cells` overrides).
- **Formulas:** `mock-formula.ts` is a stand-in (refs, ranges, + − × ÷ ^,
  SUM/AVERAGE/MIN/MAX/COUNT/ROUND). The real engine replaces it.

## Shared pieces (lifted, not copied)

- `DocsCollabSidebarPanel` → `src/sidebar-panel` (`SidebarPanel`). Docs keeps a
  re-export shim; the BEM class names stay `docs-collab-sidebar-panel*` so
  nothing in Docs changes visually.
- `FormatBarIconButton` + a `FormatBar` / `FormatBarSeparator` wrapper →
  `src/format-bar`. Docs' format bar imports the button from there.
- `CollectionSidebarRow` got optional `menuItems` (a "⋯" menu per row).
- `AppSwitchButton` shows the future-app icon when the subtitle names a future
  app (Sheets) that is not registered yet.
- Reused as-is: `SidebarSection`, `FieldLabelRow` (inline), `Switch`, `Input`,
  `Select`, `DropdownMenu`, `AlertDialog`, `Tag`, `listWindowRange`.

## Interaction

- **Grid:** `role="grid"`, roving focus (one cell `tabIndex=0`), Tab leaves the
  grid (no trap). Arrows / Ctrl+arrows / Home / End / PgUp / PgDn move;
  Shift extends; Enter or F2 edits, Esc cancels, typing starts an edit;
  Delete clears; Ctrl+B / Ctrl+I; Ctrl+Space column, Shift+Space row.
- **Windowing:** rows and columns, both from `listWindowRange`. 3,000 rows
  render ~40 row elements; 20,000-row story included.
- **Row numbers:** grid number = formula number (data row 1 = "1"), header row
  shows column names. `aria-rowindex` counts the header (ARIA requires it);
  `aria-rowindextext` was dropped because axe 4.14 flags it.
- **Formatting scope:** number format / decimals / percent apply to whole
  columns (YCSV types are per column). Bold / italic / align go to the column
  when whole columns are selected, otherwise to per-cell overrides.
- **Wrap** button is shown but disabled (v1: wrap off).
- **Settings panel:** dialog norm — inline label+description | control rows,
  autosave (text commits on blur / Enter). Sections: Workbook, Sheet, Column.
- **Sheet nav:** add (+), rename (F2 or menu, inline field), move up/down via
  menu (no drag yet), delete with confirm; the last sheet cannot be deleted.
- **Footer:** row/column counts, and Sum / Average / Count for a numeric
  selection (Docs' word-count tag slot).
- Strings are English in `sheets-labels.ts`, like the rest of the UI.

## Not done

- No app registration (`WORKSPACE_APP_IDS`, route, rail tile) — chunk #2442.
  Storybook has a temporary `sheets` route for the stories.
- No YCSV load/save, collab, Drive, track changes, comments (as asked).
- No undo/redo, clipboard, fill handle, column resize, drag-reorder of sheets,
  sort/filter, validation feedback in cells, locale formula notation.
- Narrow layout: the shared layout turns the sheet list into a drawer; the
  settings panel has no mobile drawer of its own yet (it hides, toggle reopens).
