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
      return rule.text ? { kind: "contains", value: rule.text } : undefined;
    case "containsBlanks":
      return { kind: "empty" };
    case "duplicateValues":
      return { kind: "duplicates" };
    case "expression": {
      // What this app exports comes back as it went out: `B2<0`, `LEN(B2)=0`.
      const f = operand.replace(/\s+/g, "");
      if (f === `${first}<0`) return { kind: "negative" };
      if (f === `LEN(${first})=0`) return { kind: "empty" };
      if (f === `${first}=TRUE`) return { kind: "checked" };
      if (f === `${first}=FALSE`) return { kind: "unchecked" };
      return undefined;
    }
    default:
      return undefined;
  }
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
): void {
  if (!formats?.length) return;
  const opts = { offset, sheetName, lost: (what: string) => report.add("lost", what) };
  // Per column, in Excel's priority order; the first must end up outermost.
  const perColumn = new Map<number, { preset: RulePreset; look: RuleLook }[]>();
  for (const format of formats) {
    for (const rule of format.rules) {
      const range = /^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/.exec(format.ref.trim());
      const c = range ? colIndex(range[1] as string) : -1;
      const def = columns[c];
      const first = range ? `${range[1]}${range[2]}` : "";
      const preset =
        range && range[1] === range[3] && Number(range[2]) <= opts.offset + 1
          ? presetOf(rule, first)
          : undefined;
      const look = rule.look ?? {};
      if (!def?.ref || !preset || Object.keys(look).length === 0) {
        opts.lost(
          `A conditional format Sheets cannot keep (${opts.sheetName} ${format.ref}): ${rule.type}`,
        );
        continue;
      }
      perColumn.set(c, [...(perColumn.get(c) ?? []), { preset, look }]);
    }
  }
  for (const [c, rules] of perColumn) {
    const def = columns[c] as ColumnDef;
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
      look: ruleLook(rule.style),
    })),
  }));
}
