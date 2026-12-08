import type ExcelJS from "exceljs";
import { parseChain, type RulePreset } from "../model/cond-format";
import type { SheetColumn } from "../model/view";
import { colLetters } from "./a1";

const argb = (hex: string) => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return `FF${full.toUpperCase()}`;
};

const text = (value: string) => `"${value.replaceAll('"', '""')}"`;

/** A preset as an Excel "formula" condition over the column's first data row. */
function excelCondition(preset: RulePreset, letter: string, first: number, last: number): string {
  const here = `${letter}${first}`;
  switch (preset.kind) {
    case "negative":
      return `${here}<0`;
    case "greater":
      return `${here}>${preset.value}`;
    case "less":
      return `${here}<${preset.value}`;
    case "equal":
      return `${here}=${typeof preset.value === "number" ? preset.value : text(preset.value)}`;
    case "contains":
      return `ISNUMBER(SEARCH(${text(preset.value)},${here}))`;
    case "empty":
      return `LEN(${here})=0`;
    case "duplicates":
      return `AND(LEN(${here})>0,COUNTIF($${letter}$${first}:$${letter}$${last},${here})>1)`;
    case "checked":
      return `${here}=TRUE`;
    case "unchecked":
      return `${here}=FALSE`;
  }
}

/**
 * The column's conditional formatting rules (cond-format.ts) as Excel conditional formats
 * over its data rows. Only the rules a preset made go out; a custom formula of the file has
 * no Excel form here and is left out (the static colours still export).
 * Returns the number of rules it could not write.
 */
export function addConditionalFormats(
  ws: ExcelJS.Worksheet,
  col: SheetColumn,
  c: number,
  firstRow: number,
  rows: number,
): number {
  if (rows === 0 || !col.rawStyle) return 0;
  const letter = colLetters(c);
  const lastRow = firstRow + rows - 1;
  const rules: ExcelJS.ConditionalFormattingRule[] = [];
  let skipped = 0;
  let priority = 1;
  for (const target of ["fill", "color"] as const) {
    const formula = col.rawStyle[target];
    if (typeof formula !== "string") continue;
    const chain = parseChain(formula, col.ref);
    if (chain.tail) skipped += 1;
    for (const rule of chain.rules) {
      if (!rule.preset) {
        skipped += 1;
        continue;
      }
      rules.push({
        type: "expression",
        priority: priority++,
        formulae: [excelCondition(rule.preset, letter, firstRow, lastRow)],
        style:
          target === "fill"
            ? { fill: { type: "pattern", pattern: "solid", bgColor: { argb: argb(rule.color) } } }
            : { font: { color: { argb: argb(rule.color) } } },
      });
    }
  }
  if (rules.length)
    ws.addConditionalFormatting({ ref: `${letter}${firstRow}:${letter}${lastRow}`, rules });
  return skipped;
}
