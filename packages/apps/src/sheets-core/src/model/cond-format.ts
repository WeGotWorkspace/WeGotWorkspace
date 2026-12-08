/*
 * Conditional formatting (issue #2656), on the column styling formulas of YCSV §3.3.1: a
 * rule is one `IF(condition, "#colour")` link, and a column's rules are a chain of them in
 * `style.fill` (background) or `style.color` (text):
 *
 *   fill: IF(@score < 0, "#ea9999", IF(@score > 100, "#b6d7a8"))
 *
 * The first rule that holds wins. A trailing hex (`…, "#ffffff")`) is the colour of every
 * other cell. Nothing new is added to the file format, so another reader renders the same.
 *
 * Presets make the chain; `parseChain` reads any chain back, so a file written by hand
 * lists its rules too (a condition no preset makes is a "custom" rule, kept as written).
 * A formula that is not a chain of colour literals is kept whole as the chain's `tail`.
 */

export type RulePreset =
  | { kind: "negative" | "empty" | "duplicates" | "checked" | "unchecked" }
  | { kind: "greater" | "less"; value: number }
  | { kind: "equal"; value: number | string }
  | { kind: "contains"; value: string };

export type RuleKind = RulePreset["kind"];
export type RuleTarget = "fill" | "color";

/** One link of a chain: its condition as written and its colour; the preset when it is one. */
export type ChainRule = {
  condition: string;
  color: string;
  preset?: RulePreset;
  /** The formula after this link, as written (what applies when this one does not). */
  rest: string | undefined;
};

export type Chain = {
  rules: ChainRule[];
  /** A trailing colour literal: the colour of every cell no rule matches. */
  base?: string;
  /** A rest that is no chain (kept as written, never rewritten). */
  tail?: string;
};

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const BARE = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;

/** This row's cell of a column (`@prijs`; a name that needs quotes, or ends in a digit, is quoted). */
export function hereRef(ref: string): string {
  return BARE.test(ref) && !/\d$/.test(ref) ? `@${ref}` : `@'${ref.replaceAll("'", "''")}'`;
}

/** The whole column (`prijs`). */
export function columnRef(ref: string): string {
  return BARE.test(ref) && !/\d$/.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`;
}

const text = (value: string) => `"${value.replaceAll('"', '""')}"`;
const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const TEXT = String.raw`"((?:[^"]|"")*)"`;
const unquote = (value: string) => value.replaceAll('""', '"');
const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The condition of a preset on a column, as it is written to the file. */
export function presetCondition(preset: RulePreset, ref: string): string {
  const here = hereRef(ref);
  switch (preset.kind) {
    case "negative":
      return `${here} < 0`;
    case "greater":
      return `${here} > ${preset.value}`;
    case "less":
      return `${here} < ${preset.value}`;
    case "equal":
      return `${here} = ${typeof preset.value === "number" ? preset.value : text(preset.value)}`;
    case "contains":
      return `ISNUMBER(SEARCH(${text(preset.value)}, ${here}))`;
    // LEN, not `= ""`: a 0 also equals a blank (§8.6).
    case "empty":
      return `LEN(${here}) = 0`;
    case "duplicates":
      return `AND(LEN(${here}) > 0, COUNTIF(${columnRef(ref)}, ${here}) > 1)`;
    case "checked":
      return `${here} = TRUE()`;
    case "unchecked":
      return `${here} = FALSE()`;
  }
}

/** The preset a condition is, or undefined for any other condition. */
export function recognisePreset(condition: string, ref: string): RulePreset | undefined {
  const c = condition.trim();
  const here = escapeRe(hereRef(ref));
  for (const kind of ["negative", "empty", "duplicates", "checked", "unchecked"] as const)
    if (c === presetCondition({ kind }, ref)) return { kind };
  const compare = new RegExp(`^${here} ([<>=]) (${NUMBER}|${TEXT})$`).exec(c);
  if (compare) {
    const [, op, operand, quoted] = compare;
    if (quoted !== undefined)
      return op === "=" ? { kind: "equal", value: unquote(quoted) } : undefined;
    const value = Number(operand);
    return { kind: op === ">" ? "greater" : op === "<" ? "less" : "equal", value };
  }
  const contains = new RegExp(`^ISNUMBER\\(SEARCH\\(${TEXT}, ${here}\\)\\)$`).exec(c);
  return contains ? { kind: "contains", value: unquote(contains[1] ?? "") } : undefined;
}

/** Split `NAME(a, b, c)` into its top-level arguments; null when the text is not one call. */
function callArgs(source: string, name: string): string[] | null {
  const s = source.trim();
  if (s.slice(0, name.length + 1).toUpperCase() !== `${name}(` || !s.endsWith(")")) return null;
  const args: string[] = [];
  let depth = 0;
  let quote = "";
  let start = name.length + 1;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i] as string;
    if (quote) {
      // A doubled quote inside a literal is an escaped quote: closes and reopens, harmless.
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      if (depth === 0) {
        // The call closed before the end of the text: `IF(a) + IF(b)` is no single call.
        if (i !== s.length - 1) return null;
        args.push(s.slice(start, i));
        return args;
      }
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      args.push(s.slice(start, i));
      start = i + 1;
    }
  }
  return null;
}

const literalColor = (source: string): string | undefined => {
  const m = /^"(#[0-9a-f]{3}(?:[0-9a-f]{3})?)"$/i.exec(source.trim());
  return m ? (m[1] as string).toLowerCase() : undefined;
};

/** Read a style formula (or a hex) as a chain of `IF(condition, "#colour", rest)` links. */
export function parseChain(formula: string | undefined, ref: string): Chain {
  const chain: Chain = { rules: [] };
  let rest = formula?.trim();
  while (rest) {
    if (HEX.test(rest)) {
      chain.base = rest.toLowerCase();
      break;
    }
    const args = callArgs(rest, "IF");
    const color =
      args && args.length >= 2 && args.length <= 3 ? literalColor(args[1] ?? "") : undefined;
    if (!args || !color) {
      const quoted = literalColor(rest);
      if (quoted) chain.base = quoted;
      // A left-over `""` or `FALSE` says "no colour": same as no rest.
      else if (!/^(""|FALSE)$/i.test(rest)) chain.tail = rest;
      break;
    }
    const condition = (args[0] ?? "").trim();
    const next = args[2]?.trim() || undefined;
    chain.rules.push({ condition, color, preset: recognisePreset(condition, ref), rest: next });
    rest = next;
  }
  return chain;
}

const link = (condition: string, color: string, rest: string | undefined) =>
  `IF(${condition}, ${text(color.toLowerCase())}${rest ? `, ${rest}` : ""})`;

/** The formula that applies `rule` first and the existing formula (or hex) otherwise, untouched. */
export function addRule(existing: string | undefined, rule: { condition: string; color: string }) {
  const rest = existing?.trim();
  return link(rule.condition, rule.color, rest ? (HEX.test(rest) ? text(rest) : rest) : undefined);
}

/**
 * The formula without rule number `index`. The links after it stay as written; the ones
 * before it are written again from their parts. Undefined when nothing is left.
 */
export function removeRule(formula: string | undefined, ref: string, index: number) {
  const chain = parseChain(formula, ref);
  const { rules } = chain;
  let rest: string | undefined;
  let before = index - 1;
  if (index === rules.length && chain.tail) {
    // The number past the last rule is the tail (a rest that is no chain): drop it.
    before = rules.length - 1;
  } else {
    const gone = rules[index];
    if (!gone) return formula;
    rest = gone.rest;
    // A hex left alone is the plain colour: the column just has a fill again.
    const quoted = rest ? literalColor(rest) : undefined;
    if (quoted) rest = quoted;
  }
  for (let i = before; i >= 0; i -= 1) {
    const rule = rules[i] as ChainRule;
    rest = link(rule.condition, rule.color, rest && HEX.test(rest) ? text(rest) : rest);
  }
  return rest;
}

/**
 * Set the colour every cell gets when no rule matches (the format bar on a column that has
 * rules). Undefined removes it. The rules stay; no rules left means the plain colour.
 */
export function setBase(formula: string | undefined, ref: string, hex: string | undefined) {
  const chain = parseChain(formula, ref);
  if (chain.rules.length === 0 && !chain.tail) return hex;
  let rest = hex ? text(hex.toLowerCase()) : undefined;
  for (let i = chain.rules.length - 1; i >= 0; i -= 1) {
    const rule = chain.rules[i] as ChainRule;
    rest = link(rule.condition, rule.color, rest);
  }
  return rest;
}

/** A column `style` mapping with the rule added to its fill or text colour chain. */
export function styleWithRule(
  style: Record<string, unknown> | undefined,
  ref: string,
  rule: { preset: RulePreset; target: RuleTarget; color: string },
): Record<string, unknown> {
  const existing = style?.[rule.target];
  return {
    ...style,
    [rule.target]: addRule(typeof existing === "string" ? existing : undefined, {
      condition: presetCondition(rule.preset, ref),
      color: rule.color,
    }),
  };
}

/** A column `style` mapping without rule `index` of a chain; undefined when nothing is left. */
export function styleWithoutRule(
  style: Record<string, unknown> | undefined,
  ref: string,
  target: RuleTarget,
  index: number,
): Record<string, unknown> | undefined {
  const existing = style?.[target];
  if (typeof existing !== "string") return style;
  const next: Record<string, unknown> = { ...style };
  const formula = removeRule(existing, ref, index);
  if (formula === undefined) delete next[target];
  else next[target] = formula;
  return Object.keys(next).length ? next : undefined;
}

/** The plain-language name of a preset, for the rules list and the menu. */
export function describePreset(
  preset: RulePreset,
  say: {
    negative: string;
    empty: string;
    duplicates: string;
    checked: string;
    unchecked: string;
    greater: (value: number) => string;
    less: (value: number) => string;
    equal: (value: number | string) => string;
    contains: (value: string) => string;
  },
): string {
  switch (preset.kind) {
    case "greater":
      return say.greater(preset.value);
    case "less":
      return say.less(preset.value);
    case "equal":
      return say.equal(preset.value);
    case "contains":
      return say.contains(preset.value);
    default:
      return say[preset.kind];
  }
}

/** The conditions that make sense for a column type, in menu order. */
export function kindsForType(type: string | undefined): RuleKind[] {
  switch (type) {
    case "number":
    case "currency":
    case "percent":
      return ["negative", "greater", "less", "equal", "empty", "duplicates"];
    case "boolean":
      return ["checked", "unchecked", "empty"];
    case "date":
    case "time":
    case "datetime":
      return ["empty", "duplicates"];
    default:
      return ["equal", "contains", "empty", "duplicates"];
  }
}

/** The colour a one-click preset starts with: red text for negatives, a soft fill otherwise. */
export function defaultRuleLook(kind: RuleKind): { target: RuleTarget; color: string } {
  switch (kind) {
    case "negative":
      return { target: "color", color: "#cc0000" };
    case "checked":
      return { target: "fill", color: "#b6d7a8" };
    case "unchecked":
      return { target: "fill", color: "#d9d9d9" };
    case "duplicates":
      return { target: "fill", color: "#ea9999" };
    default:
      return { target: "fill", color: "#ffe599" };
  }
}
