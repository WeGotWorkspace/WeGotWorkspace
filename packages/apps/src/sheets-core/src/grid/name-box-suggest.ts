// Suggestions for the name box ("Go to"): cells, columns and other sheets that match what is typed.

export type NameBoxOption = {
  id: string;
  kind: "cell" | "column" | "sheet";
  label: string;
  detail?: string;
  /** What `goTo` resolves (cell and column). */
  target?: string;
  /** The sheet to jump to (kind "sheet"). */
  sheetId?: string;
};

export type NameBoxSource = {
  /** `ref` as the person types it (case-insensitive), `label` as the grid writes it, `name` the heading. */
  columns: { ref: string; label: string; name?: string }[];
  rowCount: number;
  sheets: { id: string; name: string }[];
  currentSheetId: string;
};

const MAX_OPTIONS = 8;
const MAX_CELLS = 5;

/** Cells (`prijs3`), columns (`prijs`) and sheets that match `query`; the closest match first. */
export function suggestTargets(query: string, source: NameBoxSource): NameBoxOption[] {
  const q = query.trim().toLowerCase();
  // A range (`a1:b4`) is typed out, not picked.
  if (!q || q.includes(":")) return [];
  const { columns, rowCount, sheets, currentSheetId } = source;
  const options: NameBoxOption[] = [];

  // `prijs` or `prijs1`: the rows of a column whose row number starts with the digits typed.
  const split = /^(.*?)(\d*)$/.exec(q);
  const refPart = split?.[1] ?? q;
  const digits = split?.[2] ?? "";
  const column = columns.find((c) => c.ref.toLowerCase() === refPart);
  if (column && refPart) {
    let found = 0;
    for (let n = 1; n <= rowCount && found < MAX_CELLS; n++) {
      if (!String(n).startsWith(digits)) continue;
      const label = `${column.label}${n}`;
      options.push({ id: `cell:${label}`, kind: "cell", label, target: label });
      found++;
    }
  }

  const matching = columns.filter(
    (c) => c.ref.toLowerCase().startsWith(q) || (c.name ?? "").toLowerCase().startsWith(q),
  );
  matching.sort((a, b) => Number(b.ref.toLowerCase() === q) - Number(a.ref.toLowerCase() === q));
  for (const c of matching) {
    options.push({
      id: `column:${c.label}`,
      kind: "column",
      label: c.label,
      detail: c.name && c.name !== c.ref ? c.name : undefined,
      target: c.label,
    });
  }

  for (const sheet of sheets) {
    if (sheet.id === currentSheetId || !sheet.name.toLowerCase().includes(q)) continue;
    options.push({ id: `sheet:${sheet.id}`, kind: "sheet", label: sheet.name, sheetId: sheet.id });
  }

  // An exact match first (typing `a1` lists A1 before A10).
  options.sort((a, b) => Number(b.label.toLowerCase() === q) - Number(a.label.toLowerCase() === q));
  return options.slice(0, MAX_OPTIONS);
}
