import { addRule, presetCondition, type RulePreset } from "../model/cond-format";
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
    fill?: string;
    color?: string;
  }[];
};

const hex = (argb: unknown): string | undefined => {
  if (typeof argb !== "string") return undefined;
  const m = /^(?:FF)?([0-9a-f]{6})$/i.exec(argb);
  return m ? `#${(m[1] as string).toLowerCase()}` : undefined;
};

/** The colours of an ExcelJS rule style: the fill (dxf fills use `bgColor`) and the text colour. */
export function ruleColours(style: unknown): { fill?: string; color?: string } {
  const s = (style ?? {}) as {
    fill?: { bgColor?: { argb?: string }; fgColor?: { argb?: string } };
    font?: { color?: { argb?: string } };
  };
  return {
    fill: hex(s.fill?.bgColor?.argb) ?? hex(s.fill?.fgColor?.argb),
    color: hex(s.font?.color?.argb),
  };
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
  formats: readonly SourceConditional[],
  columns: ColumnDef[],
  opts: {
    /** Header rows above the data (data starts at A1 row `offset + 1`). */
    offset: number;
    sheetName: string;
    lost: (what: string) => void;
  },
): void {
  // Collected per column and target, in priority order; the first rule must end up outermost.
  const chains = new Map<string, { condition: string; color: string }[]>();
  for (const format of formats) {
    for (const rule of format.rules) {
      const range = /^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/.exec(format.ref.trim());
      const c = range ? colIndex(range[1] as string) : -1;
      const def = columns[c];
      const colours = { fill: rule.fill, color: rule.color };
      const first = range ? `${range[1]}${range[2]}` : "";
      const preset =
        range && range[1] === range[3] && Number(range[2]) <= opts.offset + 1
          ? presetOf(rule, first)
          : undefined;
      if (!def?.ref || !preset || (!colours.fill && !colours.color)) {
        opts.lost(
          `A conditional format Sheets cannot keep (${opts.sheetName} ${format.ref}): ${rule.type}`,
        );
        continue;
      }
      const condition = presetCondition(preset, def.ref);
      for (const target of ["fill", "color"] as const) {
        const color = colours[target];
        if (!color) continue;
        const key = `${c}:${target}`;
        chains.set(key, [...(chains.get(key) ?? []), { condition, color }]);
      }
    }
  }
  for (const [key, rules] of chains) {
    const [c, target] = key.split(":") as [string, "fill" | "color"];
    const def = columns[Number(c)] as ColumnDef;
    // Lowest priority first, each next one wraps the formula so far.
    let formula: string | undefined;
    for (let i = rules.length - 1; i >= 0; i -= 1) formula = addRule(formula, rules[i] as never);
    const style = (def.style && typeof def.style === "object" ? def.style : {}) as Record<
      string,
      unknown
    >;
    def.style = { ...style, [target]: formula };
  }
}

/** ExcelJS keeps the formats on the worksheet but does not type them. */
export type ExcelFormats = {
  conditionalFormattings?: {
    ref: string;
    rules: ({ type: string; formulae?: unknown[]; style?: unknown } & Record<string, unknown>)[];
  }[];
};
