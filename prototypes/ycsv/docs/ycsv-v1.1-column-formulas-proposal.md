# YCSV proposal: column formulas (v1.1 candidate)

Status: **proposal**, from spike 12 (`spike/sheets-colformula`). Not part of the spec on main.
Section numbers refer to `docs/architecture/ycsv-spec.md` v1.0 on main. Text in the
"Spec text" blocks is meant to be pasted into the spec; the notes around them are not.

## Summary

A column definition may carry one `formula`. Every data row whose cell in that column is
empty gets the value of that formula, evaluated in that row. A cell with its own value is an
exception. Excel calls this a calculated column.

```yaml
columns:
  - ref: totaal
    formula: =aantal*prijs
```

```csv
product,aantal,prijs,totaal
Appels,3,0.45,
Brood,1,2.99,
Totaal,,,=SUM(totaal1:totaal2)
```

## Versioning

A v1.0 reader ignores unknown column fields (§14), so it would show the computed cells as
**blank**, without a warning. A blank total is wrong data, not a missing enrichment.

**Proposed:** a file that has at least one column `formula` writes `ycsv_version: 2`. A v1
reader then warns (§14: "a version higher than they support"), and a file without column
formulas keeps `ycsv_version: 1`, byte for byte. If the project prefers "1.1" as a name, the
integer in the file still has to change; §14 only defines integer versions.

Alternative considered: keep `ycsv_version: 1` and rely on §14's "ignore unknown fields".
Rejected because it turns a v1.1 file into wrong numbers in a v1 tool.

## Spec text

### §3.3 Column definitions — new row in the table

> | `formula` | string | A column formula (§8.11): computes every empty cell of the column. Starts with `=`. |

### §8.11 Column formulas (new)

> A column definition may have a `formula`. It computes the column's **empty cells**:
>
> - **Where it applies.** In every data row, a cell of the column that is empty in the CSV
>   body has the value of the formula, evaluated in that row. The header row (row 0) is never
>   computed. A **fully empty row** (§7.2) stays empty: its cells are blank, also in a formula
>   column, so separator rows show nothing and a new row computes only once something is
>   typed into it.
> - **Same row.** A bare ref (`prijs`, §8.2) is the cell in the row being computed. This is
>   the normal form. A ref with a row number (`tarief1`, `$tarief$1`) names that one cell in
>   every row. Ranges (`SUM(totaal1:totaal10)`) mean the same range in every row.
> - **Another row.** `OFFSET(ref, n, 0)` with a bare `ref` and a whole number `n` is the cell
>   `n` rows below (negative: above) in the same column `ref`, in the current row order.
>   Before row 1 or after the last row it is `#REF!`. A running balance is
>   `=IFERROR(OFFSET(saldo,-1,0),0)+bedrag`, or `=OFFSET(saldo,-1,0)+bedrag` with an
>   exception in row 1.
> - **Other sheets.** Cross-sheet refs follow §11.1: a row number or a range is required
>   (`=VLOOKUP(product,prijzen!product1:prijs20,2,FALSE)`). A bare cross-sheet ref has no
>   "same row" and is `#SYNTAX`, as in a cell.
> - **Exceptions.** A cell of a formula column that is not empty is an exception: it holds a
>   value or a formula of its own, and the column formula does not apply to it. A cell that
>   is the single character `'` is the empty text (§7.5): a **deliberate blank**, an exception
>   whose value is blank.
> - **Evaluation** is the same as if the formula were written in each computed cell
>   (§8.7): dependency order, `#CIRC!` for cycles, errors per cell.
> - **`cells` overrides** (§3.7) and addresses (§3.6) work on computed cells as on any cell.
>   `cells.<address>.type` changes the format of a computed cell, not its formula.
> - **Validation** (§3.3.2) on a formula column applies to exceptions only; a computed value
>   is not input. `required: true` on a formula column is ignored with a warning.
>
> Example (a total row and a hand-typed value as exceptions, a deliberate blank):
>
> ```yaml
> columns:
>   - ref: product
>   - ref: aantal
>   - ref: prijs
>   - ref: totaal
>     formula: =aantal*prijs
>   - ref: incl
>     formula: =totaal*(1+btw)
> defs:
>   btw: 0.21
> ```
> ```csv
> product,aantal,prijs,totaal,incl
> Appels,3,0.45,,
> Kaas,1,4.50,5,
> ,,,,
> Gratis,1,0,',
> Totaal,,,=SUM(totaal1:totaal4),
> ```
>
> `totaal` is 1.35 for Appels, 5 for Kaas (typed), blank for the empty row and for Gratis
> (`'`), and the sum on the last row. `incl` is computed in every non-empty row, the total
> row included.

### §8.9 Filling, pasting and moving — added paragraph

> **Formula columns.** Writing the column formula itself into a cell of its column (by
> typing, fill or paste) empties the cell: it is computed again. Fill and paste of a computed
> cell into the same column therefore write nothing. Into another column they write the
> formula as a cell formula, shifted as usual. Exceptions move with their row (sort, move,
> cut and paste), like any cell.

### §8.1 Function set — Lookup row

> Add `OFFSET` (only the form of §8.11: a bare same-row ref, a whole-number row offset, column
> offset 0 or absent). Other forms are outside v1.1 (import keeps the last value, §8.1).

### Appendix A.6 — added lines

```
for each column with a formula F:
  for each data row that is not an empty row (§7.2):
    if the cell is empty: the cell is a FORMULA cell with F, evaluated in this row
    if the cell is "'":   the cell is blank (an exception)
    otherwise:            the cell keeps its own value or formula (an exception)
```

### Appendix B (writers) — added bullets

> - Write a column formula as `formula` on the column definition and leave its computed cells
>   empty. Write `ycsv_version: 2` when any column has a `formula`.
> - Write an exception that is blank as `'`.
> - Prefer bare same-row refs (`=aantal*prijs`) over row-numbered ones (`=aantal3*prijs3`) in
>   cell formulas too: inserting a row then changes one line of the file instead of every
>   formula below it.

### Appendix C (import and export) — added bullets

> - **Export to XLSX/ODS:** a column formula is written as one formula per computed cell, with
>   row numbers (`=B2*C2`), and correct cached values or none (as for any formula). Exporters
>   may also write the range as an Excel table whose column has a calculated column formula
>   (`[@aantal]*[@prijs]`), so Excel extends it to new rows. Blank exceptions export as empty
>   cells.
> - **Import:** when every non-empty row of a column has the same formula once its own-row
>   refs are made bare (`=B2*C2`, `=B3*C3`, … → `=aantal*prijs`), the importer may offer it as
>   a column formula; rows that differ become exceptions, and a blank cell in a non-empty row
>   becomes `'`, so no value changes. An Excel table's calculated column formula is such an
>   offer by itself. The import report lists the column and its exceptions.
> - **Plain CSV** (§2.4) cannot hold a column formula. Saving a `.csv` that has one is a
>   YCSV-only feature (the editor asks to switch to `.ycsv`), or writes the formula into every
>   computed cell.

## Not proposed

- **A row formula** (one formula for every cell of a row) — no use case seen.
- **Structured refs** (`[@prijs]`) in the file. Bare refs already mean "this row"; the
  table form stays an export detail.
- **Relative-row syntax** (`prijs[-1]`, `prijs@-1`). `OFFSET` is Excel's own form and
  exports unchanged; a new syntax would need its own export rule.
- **A row-level "exempt" flag** instead of `'`. `'` is already the spec's empty text and needs
  no new syntax; a v1 reader also sees it as an empty-looking text cell.
