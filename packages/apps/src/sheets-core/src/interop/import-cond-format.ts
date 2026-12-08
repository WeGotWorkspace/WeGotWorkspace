import { styleWithRule, type RuleLook, type RulePreset } from "../model/cond-format";
import type { ColumnDef } from "../ycsv/types";
import { colIndex } from "./a1";

/** One Excel conditional format as the reader hands it over (colours as `#rrggbb`). */
export type SourceConditional = {
  /** A1 range(s), space separated. */
  ref: string;
  rules: {
    type: string;
    operator?: string;
    formulae?: unknown[];
    text?: string;
    /** Excel priority: the lower number wins. */
    priority?: number;
    look?: RuleLook;
  }[];
};

const hex = (argb: unknown): string | undefined => {
  if (typeof argb !== "string") return undefined;
  const m = /^(?:FF)?([0-9a-f]{6})$/i.exec(argb);
  return m ? `#${(m[1] as string).toLowerCase()}` : undefined;
};

/** The look of an ExcelJS rule style: fill (dxf fills use `bgColor`), text colour and marks. */
export function ruleLook(style: unknown): RuleLook {
  const s = (style ?? {}) as {
    fill?: { bgColor?: { argb?: string }; fgColor?: { argb?: string } };
    font?: {
      color?: { argb?: string };
      bold?: boolean;
      italic?: boolean;
      underline?: unknown;
      strike?: boolean;
    };
  };
  const look: RuleLook = {};
  const fill = hex(s.fill?.bgColor?.argb) ?? hex(s.fill?.fgColor?.argb);
  const color = hex(s.font?.color?.argb);
  if (fill) look.fill = fill;
  if (color) look.color = color;
  if (s.font?.bold) look.bold = true;
  if (s.font?.italic) look.italic = true;
  if (s.font?.underline) look.underline = true;
  if (s.font?.strike) look.strikethrough = true;
  return look;
}

const text = (v: unknown): string | undefined => {
  const m = /^"((?:[^"]|"")*)"$/.exec(String(v ?? "").trim());
  return m ? (m[1] as string).replaceAll('""', '"') : undefined;
};

/** A formula without spaces and `$` outside its text literals (`B2 > 10` and `$B$2>10` read alike). */
function compact(formula: string): string {
  let out = "";
  let inText = false;
  for (const ch of formula) {
    if (ch === '"') inText = !inText;
    if (!inText && (/\s/.test(ch) || ch === "$")) continue;
    out += ch;
  }
  return out;
}

const NUM = String.raw`-?\d+(?:\.\d+)?`;
const STR = String.raw`"((?:[^"]|"")*)"`;
const unquote = (v: string) => v.replaceAll('""', '"');
const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The preset a formula condition over `first` (the first cell of the range) is. */
function presetOfFormula(formula: string, first: string): RulePreset | undefined {
  const f = compact(formula);
  const here = escapeRe(first);
  const letters = escapeRe(first.replace(/\d+$/, ""));
  if (f === `${first}<0`) return { kind: "negative" };
  if (f === `LEN(${first})=0`) return { kind: "empty" };
  if (f === `${first}=TRUE`) return { kind: "checked" };
  if (f === `${first}=FALSE`) return { kind: "unchecked" };
  const compare = new RegExp(`^${here}([<>=])(${NUM})$`).exec(f);
  if (compare) {
    const value = Number(compare[2]);
    return { kind: compare[1] === ">" ? "greater" : compare[1] === "<" ? "less" : "equal", value };
  }
  const same = new RegExp(`^${here}=${STR}$`).exec(f);
  if (same) return { kind: "equal", value: unquote(same[1] ?? "") };
  const contains =
    new RegExp(`^ISNUMBER\\(SEARCH\\(${STR},${here}\\)\\)$`).exec(f) ??
    new RegExp(`^NOT\\(ISERROR\\(SEARCH\\(${STR},${here}\\)\\)\\)$`).exec(f);
  if (contains) return { kind: "contains", value: unquote(contains[1] ?? "") };
  if (
    new RegExp(
      `^AND\\(LEN\\(${here}\\)>0,COUNTIF\\(${letters}\\d*:${letters}\\d*,${here}\\)>1\\)$`,
    ).test(f)
  )
    return { kind: "duplicates" };
  return undefined;
}

/** The preset an Excel rule means, when it is one of the everyday ones. */
function presetOf(rule: SourceConditional["rules"][number], first: string): RulePreset | undefined {
  const operand = String(rule.formulae?.[0] ?? "").trim();
  const n = Number(operand);
  switch (rule.type) {
    case "cellIs": {
      const quoted = text(operand);
      if (rule.operator === "equal" && quoted !== undefined)
        return { kind: "equal", value: quoted };
      if (operand === "" || !Number.isFinite(n)) return undefined;
      if (rule.operator === "greaterThan") return { kind: "greater", value: n };
      if (rule.operator === "lessThan") return { kind: "less", value: n };
      if (rule.operator === "equal") return { kind: "equal", value: n };
      return undefined;
    }
    case "containsText":
      // ExcelJS reads a blanks rule as containsText/containsBlanks and never reads `text`:
      // the words are in the formula (`NOT(ISERROR(SEARCH("x",B2)))`).
      if (rule.operator === "containsBlanks") return { kind: "empty" };
      if (rule.operator && rule.operator !== "containsText") return undefined;
      if (rule.text) return { kind: "contains", value: rule.text };
      return presetOfFormula(operand, first);
    case "containsBlanks":
      return { kind: "empty" };
    case "duplicateValues":
      return { kind: "duplicates" };
    // What this app exports comes back as it went out (`B2>10`, `LEN(B2)=0`, …).
    case "expression":
      return presetOfFormula(operand, first);
    default:
      return undefined;
  }
}

/**
 * The column a ref is a rule on, and the first cell its formulas are relative to: every
 * area must be this one column, covering all data rows (or the whole column). Undefined
 * for anything else (a part of the column, several columns).
 */
function columnOfRef(
  ref: string,
  offset: number,
  rows: number,
): { c: number; first: string } | undefined {
  let found: { c: number; first: string } | undefined;
  for (const area of ref.trim().split(/\s+/)) {
    const m = /^\$?([A-Z]+)(?:\$?(\d+))?(?::\$?([A-Z]+)(?:\$?(\d+))?)?$/i.exec(area);
    if (!m) return undefined;
    const letters = (m[1] as string).toUpperCase();
    const end = (m[3] ?? letters).toUpperCase();
    if (letters !== end) return undefined;
    // `B:B` has no rows; `B2` is a single cell.
    const whole = m[2] === undefined && m[3] !== undefined && m[4] === undefined;
    const r1 = whole ? 1 : Number(m[2]);
    const r2 = whole ? Infinity : Number(m[4] ?? m[2]);
    if (!whole && m[2] === undefined) return undefined;
    if (r1 > offset + 1 || r2 < offset + rows) return undefined;
    const here = { c: colIndex(letters), first: `${letters}${r1}` };
    if (found && found.c !== here.c) return undefined;
    found ??= here;
  }
  return found;
}

/**
 * Excel conditional formats that are one column's everyday presets become the column's
 * styling formulas (cond-format.ts); everything else is named in the report.
 */
export function importConditionalFormats(
  formats: readonly SourceConditional[] | undefined,
  columns: ColumnDef[],
  /** Header rows above the data (data starts at A1 row `offset + 1`). */
  offset: number,
  sheetName: string,
  report: { add: (kind: "lost", what: string) => void },
  /** Data rows under the header. */
  rows: number,
): void {
  if (!formats?.length) return;
  const lost = (format: SourceConditional, rule: SourceConditional["rules"][number]) =>
    report.add(
      "lost",
      `A conditional format Sheets cannot keep (${sheetName} ${format.ref}): ${rule.type}`,
    );
  const perColumn = new Map<
    number,
    { preset: RulePreset; look: RuleLook; priority: number; order: number }[]
  >();
  let order = 0;
  for (const format of formats) {
    const target = columnOfRef(format.ref, offset, rows);
    for (const rule of format.rules) {
      const def = target && columns[target.c];
      const preset = target ? presetOf(rule, target.first) : undefined;
      const look = rule.look ?? {};
      if (!target || !def?.ref || !preset || Object.keys(look).length === 0) {
        lost(format, rule);
        continue;
      }
      perColumn.set(target.c, [
        ...(perColumn.get(target.c) ?? []),
        { preset, look, priority: rule.priority ?? Number.MAX_SAFE_INTEGER, order: order++ },
      ]);
    }
  }
  for (const [c, found] of perColumn) {
    const def = columns[c] as ColumnDef;
    // Priority 1 wins; the sheet's order is no priority order.
    const rules = [...found].sort((a, b) => a.priority - b.priority || a.order - b.order);
    let style = (def.style && typeof def.style === "object" ? def.style : undefined) as
      Record<string, unknown> | undefined;
    // Lowest priority first: each rule is put in front of the ones before it.
    for (let i = rules.length - 1; i >= 0; i -= 1)
      style = styleWithRule(style, def.ref as string, rules[i] as never);
    def.style = style;
  }
}

/** ExcelJS keeps the formats on the worksheet but does not type them. */
export type ExcelFormats = {
  conditionalFormattings?: {
    ref: string;
    rules: ({ type: string; formulae?: unknown[]; style?: unknown } & Record<string, unknown>)[];
  }[];
};

/** The worksheet's conditional formats as the converter reads them. */
export function readConditional(ws: unknown): SourceConditional[] {
  return ((ws as ExcelFormats).conditionalFormattings ?? []).map((format) => ({
    ref: format.ref,
    rules: format.rules.map((rule) => ({
      type: rule.type,
      operator: rule.operator as string | undefined,
      formulae: rule.formulae,
      text: rule.text as string | undefined,
      priority: typeof rule.priority === "number" ? rule.priority : undefined,
      look: ruleLook(rule.style),
    })),
  }));
}
