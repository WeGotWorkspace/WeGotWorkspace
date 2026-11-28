/**
 * Spike 12 fixture: the same sheet in three notations, so only the formula storage differs.
 *
 *   product, aantal, prijs, totaal (= aantal × prijs), incl (= totaal × (1 + btw))
 *   + a last row "Totaal" with totaal = SUM over the column (an exception in the column variant)
 *
 * - `cell-num`:  per-cell formulas with row numbers, `=aantal7*prijs7` (what pointing, fill and
 *                import write today)
 * - `cell-bare`: per-cell formulas with bare same-row refs, `=aantal*prijs` (§8.2, already v1)
 * - `col`:       one formula per column in the frontmatter, the cells empty
 *
 * 5 columns: rows × 5 cells (50k rows = 250k cells). Deterministic.
 */
export type ColVariant = "cell-num" | "cell-bare" | "col";
export const COL_VARIANTS: ColVariant[] = ["cell-num", "cell-bare", "col"];

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCTS = ["Appels", "Brood", "Melk", "Kaas", "Koffie", "Thee", "Rijst", "Pasta"];

/** One data row's cells (1-based row number n) in a variant. */
export function benchRow(n: number, variant: ColVariant, rnd: () => number): string[] {
  const aantal = 1 + Math.floor(rnd() * 50);
  const prijs = ((45 + Math.floor(rnd() * 8951)) / 100).toFixed(2);
  const product = `${PRODUCTS[n % PRODUCTS.length]} ${String(n).padStart(6, "0")}`;
  if (variant === "col") return [product, String(aantal), prijs, "", ""];
  if (variant === "cell-bare") return [product, String(aantal), prijs, "=aantal*prijs", "=totaal*(1+btw)"];
  return [product, String(aantal), prijs, `=aantal${n}*prijs${n}`, `=totaal${n}*(1+btw)`];
}

function csvLine(cells: string[]): string {
  return cells.map((c) => (/[",\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(",");
}

export function benchText(dataRows: number, variant: ColVariant): string {
  const rnd = mulberry32(20261128);
  const lines: string[] = [];
  lines.push("---", "ycsv_version: 1", "columns:", "  - ref: product", "  - ref: aantal", "    type: number", "  - ref: prijs", "    type: number");
  lines.push("  - ref: totaal", "    type: number");
  if (variant === "col") lines.push("    formula: =aantal*prijs");
  lines.push("  - ref: incl", "    type: number");
  if (variant === "col") lines.push("    formula: =totaal*(1+btw)");
  lines.push("defs:", "  btw: 0.21", "---", "product,aantal,prijs,totaal,incl");
  for (let n = 1; n <= dataRows; n += 1) lines.push(csvLine(benchRow(n, variant, rnd)));
  const last = dataRows + 1;
  const incl = variant === "col" ? "" : variant === "cell-bare" ? "=totaal*(1+btw)" : `=totaal${last}*(1+btw)`;
  lines.push(csvLine(["Totaal", "", "", `=SUM(totaal1:totaal${dataRows})`, incl]));
  return `${lines.join("\n")}\n`;
}
