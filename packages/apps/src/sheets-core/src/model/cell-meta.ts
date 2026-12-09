import { refsThatMustBeQuoted } from "./id-refs";

/**
 * Cell overrides of §3.7 that change what a cell *is*: its type and number format, and the
 * original formula of a cell the engine cannot run. In the workbook they are keyed by row
 * and column id (`rowId:colId`), so sorting, moving and inserting never detach them; in the
 * file they are `cells:` entries by address (§3.6). Style overrides stay where they are.
 */
export const CELL_META = "_cellMeta";

/** The §3.7 fields held here. Other fields of a `cells:` entry are left as they were read. */
export const CELL_META_FIELDS = [
  "type",
  "currency",
  "locale",
  "minimumFractionDigits",
  "maximumFractionDigits",
  "dateStyle",
  "timeStyle",
  "excel_format",
  "source_formula",
] as const;

/** The fields that make up the cell's type and format (all but the original formula). */
export const CELL_FORMAT_FIELDS = CELL_META_FIELDS.filter((field) => field !== "source_formula");

export type CellMeta = Partial<Record<(typeof CELL_META_FIELDS)[number], unknown>>;
export type CellMetaMap = Record<string, CellMeta>;

const HELD = new Set<string>(CELL_META_FIELDS);

/** Row and column ids of one sheet, in order: what an address needs to find its cell. */
export type CellAddressSheet = {
  rowIds: readonly string[];
  cols: readonly { colId: string; ref: string }[];
};

/** `prijs3`, `'Prijs incl. BTW'3`, `$prijs$3`, or `B4` for a column without a ref (§3.6). */
export function parseCellAddress(
  key: string,
  sheet: CellAddressSheet,
): { rowId: string; colId: string } | null {
  const plain = key.replaceAll("$", "");
  const quoted = /^'((?:[^']|'')+)'(\d+)$/.exec(plain);
  const bare = quoted ? null : /^(.*\D)(\d+)$/.exec(plain);
  const ref = quoted ? (quoted[1] as string).replaceAll("''", "'") : (bare?.[1] ?? "");
  const row = Number(quoted?.[2] ?? bare?.[2]);
  if (!ref || !Number.isInteger(row) || row < 1) return null;
  const col = sheet.cols.find((c) => c.ref.toLowerCase() === ref.toLowerCase());
  const rowId = sheet.rowIds[row - 1];
  return col && rowId ? { rowId, colId: col.colId } : null;
}

/** Pulls the held fields of single-cell entries out of a file's `cells`; the rest stays. */
export function cellMetaFromFile(
  cells: unknown,
  sheet: CellAddressSheet,
): { meta: CellMetaMap; rest: Record<string, unknown> } {
  const meta: CellMetaMap = {};
  const rest: Record<string, unknown> = {};
  if (!cells || typeof cells !== "object" || Array.isArray(cells)) return { meta, rest: {} };
  for (const [key, value] of Object.entries(cells as Record<string, unknown>)) {
    const at = value && typeof value === "object" ? parseCellAddress(key, sheet) : null;
    if (!at) {
      rest[key] = value;
      continue;
    }
    const held: CellMeta = {};
    const kept: Record<string, unknown> = {};
    for (const [field, v] of Object.entries(value as Record<string, unknown>)) {
      if (HELD.has(field)) held[field as keyof CellMeta] = v;
      else kept[field] = v;
    }
    if (Object.keys(held).length) meta[`${at.rowId}:${at.colId}`] = held;
    if (Object.keys(kept).length) rest[key] = kept;
  }
  return { meta, rest };
}

/** The file's `cells` again: what was kept, plus the held fields by address. */
export function cellMetaToFile(
  meta: CellMetaMap,
  rest: unknown,
  sheet: CellAddressSheet,
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {
    ...(rest && typeof rest === "object" && !Array.isArray(rest)
      ? (rest as Record<string, unknown>)
      : {}),
  };
  const quote = refsThatMustBeQuoted(sheet.cols.map((c) => c.ref));
  const cols = new Map(sheet.cols.map((c) => [c.colId, c.ref]));
  const rows = new Map(sheet.rowIds.map((id, i) => [id, i + 1]));
  const entries = Object.entries(meta)
    .map(([key, held]) => {
      const [rowId, colId] = key.split(":") as [string, string];
      return { row: rows.get(rowId), ref: cols.get(colId), held };
    })
    .filter((e) => e.row !== undefined && e.ref)
    // File order: by column, then row, so a save is stable.
    .sort((a, b) =>
      a.ref === b.ref ? (a.row as number) - (b.row as number) : String(a.ref).localeCompare(b.ref!),
    );
  for (const { row, ref, held } of entries) {
    const r = ref as string;
    const address = `${quote.has(r) ? `'${r.replaceAll("'", "''")}'` : r}${row}`;
    const existing = out[address];
    out[address] = {
      ...(existing && typeof existing === "object" ? (existing as Record<string, unknown>) : {}),
      ...held,
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The column as one cell sees it: its own type and format fields replace the column's. A cell
 * that gives a type drops the column's format options too (a date cell in a currency column
 * has no currency), so the options of one type never leak into another.
 */
export function cellColumn<C extends object>(column: C, own: CellMeta | undefined): C {
  if (!own) return column;
  const out = { ...column } as Record<string, unknown>;
  if (own.type !== undefined)
    for (const field of CELL_FORMAT_FIELDS) if (field !== "type") delete out[field];
  for (const field of CELL_FORMAT_FIELDS) if (own[field] !== undefined) out[field] = own[field];
  return out as C;
}
