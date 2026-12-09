// #2654: filter the rows of a sheet by the values of its columns. Pure; the grid supplies the
// text of each cell (what the person sees), so a formula result filters by its shown value.

/** The sheet's filter: per column id, the values that are switched off. `null` is no filter. */
export type SheetFilter = { excluded: Record<string, string[]> } | null;

/** An empty cell has no text; the list shows it as "(Blanks)". */
export const BLANK_VALUE = "";

export type DistinctValue = { value: string; count: number };

/** The filter with a column's list of switched-off values replaced (an empty list removes it). */
export function withExcluded(
  filter: SheetFilter,
  colId: string,
  excluded: readonly string[],
): SheetFilter {
  const next = { ...(filter?.excluded ?? {}) };
  if (excluded.length === 0) delete next[colId];
  else next[colId] = [...excluded];
  return { excluded: next };
}

/** Columns with something switched off. */
export function filteredColumnIds(filter: SheetFilter): string[] {
  return filter ? Object.keys(filter.excluded).filter((id) => filter.excluded[id]!.length > 0) : [];
}

export function isFiltering(filter: SheetFilter): boolean {
  return filteredColumnIds(filter).length > 0;
}

/**
 * The rows the filter hides (row indexes). `colIds[c]` names column c; `textAt(r, c)` is the text
 * of a cell. Rows in `keep` (frozen rows, a trailing summary) are never hidden. A column the
 * sheet no longer has is ignored, and `skip` leaves one column out (its own value list).
 */
export function filteredRows(
  rowCount: number,
  colIds: readonly string[],
  filter: SheetFilter,
  textAt: (r: number, c: number) => string,
  keep: (r: number) => boolean = () => false,
  skip?: string,
): Set<number> {
  const out = new Set<number>();
  if (!filter) return out;
  const rules: { c: number; off: Set<string> }[] = [];
  for (const [colId, values] of Object.entries(filter.excluded)) {
    const c = colIds.indexOf(colId);
    if (c >= 0 && colId !== skip && values.length > 0) rules.push({ c, off: new Set(values) });
  }
  if (rules.length === 0) return out;
  for (let r = 0; r < rowCount; r += 1) {
    if (keep(r)) continue;
    if (rules.some((rule) => rule.off.has(textAt(r, rule.c)))) out.add(r);
  }
  return out;
}

/**
 * The values a column's list offers: every distinct text with its row count, over the rows the
 * other columns' filters leave (this column's own switched-off values stay listed, so they can be
 * switched on again). Blank last, the rest in natural order (numbers by size).
 */
export function distinctValues(
  rowCount: number,
  colIds: readonly string[],
  c: number,
  filter: SheetFilter,
  textAt: (r: number, c: number) => string,
  keep: (r: number) => boolean = () => false,
): DistinctValue[] {
  const others = filteredRows(rowCount, colIds, filter, textAt, keep, colIds[c]);
  const counts = new Map<string, number>();
  for (let r = 0; r < rowCount; r += 1) {
    if (keep(r) || others.has(r)) continue;
    const text = textAt(r, c);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  for (const value of filter?.excluded[colIds[c] ?? ""] ?? [])
    if (!counts.has(value)) counts.set(value, 0);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return [...counts]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) =>
      a.value === BLANK_VALUE
        ? 1
        : b.value === BLANK_VALUE
          ? -1
          : collator.compare(a.value, b.value),
    );
}

/** Values whose text contains the search (case-insensitive); an empty search keeps all. */
export function searchValues(list: readonly DistinctValue[], search: string): DistinctValue[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return [...list];
  return list.filter((v) => (v.value || "(blanks)").toLowerCase().includes(needle));
}
