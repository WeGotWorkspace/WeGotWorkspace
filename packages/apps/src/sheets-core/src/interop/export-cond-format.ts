import type ExcelJS from "exceljs";
import {
  FLAG_FIELDS,
  parseChain,
  RULE_FIELDS,
  readRules,
  type RuleLook,
  type RulePreset,
} from "../model/cond-format";
import type { CellStyle, SheetColumn } from "../model/view";
import { colLetters } from "./a1";

const argb = (hex: string) => {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return `FF${full.toUpperCase()}`;
};

const text = (value: string) => `"${value.replaceAll('"', '""')}"`;

/**
 * A preset as an Excel "formula" condition over the column's first data row; undefined when
 * Excel has no formula for it (valid / invalid follow the column's validation rules, which
 * the file keeps as Excel data validation, not as a condition).
 */
function excelCondition(
  preset: RulePreset,
  letter: string,
  first: number,
  last: number,
): string | undefined {
  const here = `${letter}${first}`;
  const column = `$${letter}$${first}:$${letter}$${last}`;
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
      return `AND(LEN(${here})>0,COUNTIF(${column},${here})>1)`;
    case "checked":
      return `${here}=TRUE`;
    case "unchecked":
      return `${here}=FALSE`;
    default:
      return undefined;
  }
}

/** The look as an Excel differential style: fill, text colour, bold, italic, underline, strike. */
function excelStyle(look: RuleLook): Partial<ExcelJS.Style> {
  const style: Partial<ExcelJS.Style> = {};
  if (look.fill)
    style.fill = { type: "pattern", pattern: "solid", bgColor: { argb: argb(look.fill) } };
  if (look.color || look.bold || look.italic || look.underline || look.strikethrough)
    style.font = {
      ...(look.color ? { color: { argb: argb(look.color) } } : null),
      ...(look.bold ? { bold: true } : null),
      ...(look.italic ? { italic: true } : null),
      ...(look.underline ? { underline: true } : null),
      ...(look.strikethrough ? { strike: true } : null),
    };
  return style;
}

/**
 * The column's conditional formatting rules (cond-format.ts) as Excel conditional formats
 * over its data rows. Only the rules a preset made, and Excel can say, go out; the others
 * are counted in the return value (the static colours still export).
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
  const { rules: found, tails } = readRules(col.rawStyle, col.ref);
  const rules: ExcelJS.ConditionalFormattingRule[] = [];
  let skipped = tails.length;
  for (const rule of found) {
    const formula = rule.preset && excelCondition(rule.preset, letter, firstRow, lastRow);
    if (!formula) {
      skipped += 1;
      continue;
    }
    rules.push({
      type: "expression",
      priority: rules.length + 1,
      formulae: [formula],
      style: excelStyle(rule.look),
    });
  }
  if (rules.length)
    ws.addConditionalFormatting({ ref: `${letter}${firstRow}:${letter}${lastRow}`, rules });
  return skipped;
}

/**
 * The column's static style with the fallback of its rule chains: a trailing colour or
 * `TRUE()` is what the cells that match no rule get, so it goes out as their plain style
 * (the rules sit on top of it in Excel). A chain that ends in a file formula has none.
 */
export function styleWithChainBases(col: SheetColumn): CellStyle | undefined {
  const style: CellStyle = { ...col.style };
  for (const field of RULE_FIELDS) {
    const formula = col.styleFormulas?.[field];
    if (!formula) continue;
    const { base, tail } = parseChain(formula, col.ref);
    if (!base || tail) continue;
    if ((FLAG_FIELDS as readonly string[]).includes(field))
      (style as Record<string, unknown>)[field] = true;
    else (style as Record<string, unknown>)[field] = base;
  }
  return Object.keys(style).length ? style : undefined;
}
