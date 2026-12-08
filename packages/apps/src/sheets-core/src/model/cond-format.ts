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
  | {
      kind: "negative" | "empty" | "duplicates" | "checked" | "unchecked" | "valid" | "invalid";
    }
  | { kind: "greater" | "less"; value: number }
  | { kind: "equal"; value: number | string }
  | { kind: "contains"; value: string };

export type RuleKind = RulePreset["kind"];
/** The style fields a rule can set (YCSV §3.3.1): two colours and four on/off marks. */
export type RuleField = "fill" | "color" | "bold" | "italic" | "underline" | "strikethrough";
export const RULE_FIELDS: readonly RuleField[] = [
  "fill",
  "color",
  "bold",
  "italic",
  "underline",
  "strikethrough",
];
export const FLAG_FIELDS = ["bold", "italic", "underline", "strikethrough"] as const;
export type FlagField = (typeof FLAG_FIELDS)[number];

/** What a rule does to a cell: colours as hex, marks as `true`. */
export type RuleLook = { fill?: string; color?: string } & Partial<Record<FlagField, true>>;

/** The `then` of a flag link in the file. */
const ON = "TRUE()";

/** One link of a chain: its condition as written and its value (a hex, or TRUE() for a mark). */
export type ChainRule = {
  condition: string;
  value: string;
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
    // Renderer functions of §3.3.1: does the cell meet its column's `validate` rules?
    case "valid":
      return `VALID(${here})`;
    case "invalid":
      return `INVALID(${here})`;
  }
}

/** The preset a condition is, or undefined for any other condition. */
export function recognisePreset(condition: string, ref: string): RulePreset | undefined {
  const c = condition.trim();
  const here = escapeRe(hereRef(ref));
  for (const kind of [
    "negative",
    "empty",
    "duplicates",
    "checked",
    "unchecked",
    "valid",
    "invalid",
  ] as const)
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

/** A link's value: a quoted hex colour, or TRUE (a mark switched on). */
const literalValue = (source: string): string | undefined => {
  const t = source.trim();
  const m = /^"(#[0-9a-f]{3}(?:[0-9a-f]{3})?)"$/i.exec(t);
  if (m) return (m[1] as string).toLowerCase();
  return /^TRUE(\(\))?$/i.test(t) ? ON : undefined;
};
/** The text of a value in a formula: hexes are quoted. */
const valueText = (value: string) => (value === ON ? ON : text(value.toLowerCase()));

/** Read a style formula (or a hex) as a chain of `IF(condition, value, rest)` links. */
export function parseChain(formula: string | undefined, ref: string): Chain {
  const chain: Chain = { rules: [] };
  let rest = formula?.trim();
  while (rest) {
    if (HEX.test(rest) || /^TRUE$/i.test(rest)) {
      chain.base = HEX.test(rest) ? rest.toLowerCase() : ON;
      break;
    }
    const args = callArgs(rest, "IF");
    const value =
      args && args.length >= 2 && args.length <= 3 ? literalValue(args[1] ?? "") : undefined;
    if (!args || !value) {
      const quoted = literalValue(rest);
      if (quoted) chain.base = quoted;
      // A left-over `""` or `FALSE` says "no colour": same as no rest.
      else if (!/^(""|FALSE)$/i.test(rest)) chain.tail = rest;
      break;
    }
    const condition = (args[0] ?? "").trim();
    const next = args[2]?.trim() || undefined;
    chain.rules.push({ condition, value, preset: recognisePreset(condition, ref), rest: next });
    rest = next;
  }
  return chain;
}

const link = (condition: string, value: string, rest: string | undefined) =>
  `IF(${condition}, ${valueText(value)}${rest ? `, ${rest}` : ""})`;

/** A rest as a formula: a plain hex or mark is the value of the other cells, so it is quoted. */
const restText = (rest: string) => (HEX.test(rest) ? text(rest) : /^TRUE$/i.test(rest) ? ON : rest);

/** The formula that applies `rule` first and the existing formula (or hex) otherwise, untouched. */
export function addRule(existing: string | undefined, rule: { condition: string; value: string }) {
  const rest = existing?.trim();
  return link(rule.condition, rule.value, rest ? restText(rest) : undefined);
}

/**
 * The formula without rule number `index`. The links after it stay as written; the ones
 * before it are written again from their parts. Undefined when nothing is left. A hex or
 * mark left alone comes back as the plain value (`#fff`, `TRUE()`).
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
    const plain = rest ? literalValue(rest) : undefined;
    if (plain) rest = plain;
  }
  for (let i = before; i >= 0; i -= 1) {
    const rule = rules[i] as ChainRule;
    rest = link(rule.condition, rule.value, rest ? restText(rest) : undefined);
  }
  return rest;
}

/**
 * Set the colour every cell gets when no rule matches (the format bar on a column that has
 * rules). Undefined removes it (a mark is set with TRUE()). The rules stay; no rules left means the plain colour.
 */
export function setBase(formula: string | undefined, ref: string, hex: string | undefined) {
  const chain = parseChain(formula, ref);
  if (chain.rules.length === 0 && !chain.tail) return hex;
  // A file's own formula after the rules is never rewritten.
  if (chain.tail) return formula;
  let rest = hex ? valueText(hex) : undefined;
  for (let i = chain.rules.length - 1; i >= 0; i -= 1) {
    const rule = chain.rules[i] as ChainRule;
    rest = link(rule.condition, rule.value, rest);
  }
  return rest;
}

/**
 * A column `style` after a whole-column format bar edit. A colour on a column with rules is
 * the colour of the other cells (under the rules); a mark on one sets or removes a `TRUE()` base. A
 * formula the file wrote that is no chain of rules (a tail) stays as written.
 */
export function styleWithFormatBarPatch(
  style: Record<string, unknown> | undefined,
  ref: string,
  patch: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...style };
  for (const [key, value] of Object.entries(patch)) {
    const written = next[key];
    const chain = typeof written === "string" ? parseChain(written, ref) : undefined;
    if ((FLAG_FIELDS as readonly string[]).includes(key) && chain && typeof written === "string") {
      if (chain.tail) continue;
      if (chain.rules.length > 0) {
        const base = setBase(written, ref, value === true ? ON : undefined);
        if (base === undefined) delete next[key];
        else next[key] = base;
        continue;
      }
    }
    if ((key === "fill" || key === "color") && typeof written === "string" && !HEX.test(written)) {
      const base = setBase(written, ref, value as string | undefined);
      if (base === undefined) delete next[key];
      else next[key] = base;
    } else if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return Object.keys(next).length ? next : undefined;
}

/** Is a mark on for the column's cells: stored `true`, or a rule chain whose base is `TRUE()`. */
export function markIsOn(value: unknown, ref: string): boolean {
  if (value === true) return true;
  return typeof value === "string" && parseChain(value, ref).base === ON;
}

/** A threshold on a percent column is typed as shown (50) and stored as the fraction (0.5). */
const scaled = (value: number, by: number) => Number((value * by).toPrecision(12));
function scalePreset(preset: RulePreset, type: string | undefined, by: number): RulePreset {
  if (type !== "percent") return preset;
  if (preset.kind === "greater" || preset.kind === "less")
    return { kind: preset.kind, value: scaled(preset.value, by) };
  if (preset.kind === "equal" && typeof preset.value === "number")
    return { kind: "equal", value: scaled(preset.value, by) };
  return preset;
}
/** The preset as the user typed it, to the one that is stored. */
export const presetFromTyped = (preset: RulePreset, type: string | undefined) =>
  scalePreset(preset, type, 0.01);
/** The stored preset, to what the dialog and the rules list show. */
export const presetToTyped = (preset: RulePreset, type: string | undefined) =>
  scalePreset(preset, type, 100);

/** A rule as the settings list shows it: one condition and everything it does. */
export type Rule = { condition: string; preset?: RulePreset; look: RuleLook };

/** The rules of a column's `style`, one per condition, and formulas that are no rule chain. */
export function readRules(
  style: Record<string, unknown> | undefined,
  ref: string,
): { rules: Rule[]; tails: { field: RuleField; text: string }[] } {
  const byCondition = new Map<string, Rule>();
  const tails: { field: RuleField; text: string }[] = [];
  for (const field of RULE_FIELDS) {
    const formula = style?.[field];
    if (typeof formula !== "string") continue;
    const chain = parseChain(formula, ref);
    for (const link of chain.rules) {
      const rule = byCondition.get(link.condition) ?? {
        condition: link.condition,
        preset: link.preset,
        look: {},
      };
      (rule.look as Record<string, string | true>)[field] = link.value === ON ? true : link.value;
      byCondition.set(link.condition, rule);
    }
    if (chain.tail) tails.push({ field, text: chain.tail });
  }
  return { rules: [...byCondition.values()], tails };
}

/** A column `style` mapping with a rule added: its condition on every field the look sets. */
export function styleWithRule(
  style: Record<string, unknown> | undefined,
  ref: string,
  rule: { preset: RulePreset; look: RuleLook },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...style };
  const condition = presetCondition(rule.preset, ref);
  for (const field of RULE_FIELDS) {
    const wanted = rule.look[field];
    if (!wanted) continue;
    const existing = next[field];
    next[field] = addRule(
      typeof existing === "string" ? existing : existing === true ? ON : undefined,
      { condition, value: wanted === true ? ON : wanted },
    );
  }
  return next;
}

/** A column `style` without a rule (every field's links with this condition). */
export function styleWithoutRule(
  style: Record<string, unknown> | undefined,
  ref: string,
  condition: string,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...style };
  for (const field of RULE_FIELDS) {
    let formula = next[field];
    if (typeof formula !== "string") continue;
    // Highest index first: removing one link does not move the numbers before it.
    const indexes = parseChain(formula, ref)
      .rules.map((link, index) => (link.condition === condition ? index : -1))
      .filter((index) => index >= 0)
      .reverse();
    for (const index of indexes) formula = removeRule(formula as string, ref, index) ?? "";
    const plain = typeof formula === "string" ? formula : "";
    if (plain === "") delete next[field];
    else next[field] = plain === ON ? true : plain;
  }
  return Object.keys(next).length ? next : undefined;
}

/**
 * A column `style` with the rule of `condition` moved one place up (-1) or down (+1): the
 * order of conditions is the order of the links in every field's chain, first match wins.
 * Each chain is written again from its parts, its tail or base colour kept as it was.
 */
export function styleWithMovedRule(
  style: Record<string, unknown> | undefined,
  ref: string,
  condition: string,
  by: -1 | 1,
): Record<string, unknown> | undefined {
  if (!style) return style;
  const order = readRules(style, ref).rules.map((rule) => rule.condition);
  const at = order.indexOf(condition);
  const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return style;
  [order[at], order[to]] = [order[to] as string, order[at] as string];
  const next: Record<string, unknown> = { ...style };
  for (const field of RULE_FIELDS) {
    const formula = style[field];
    if (typeof formula !== "string") continue;
    const chain = parseChain(formula, ref);
    const sorted = [...chain.rules].sort(
      (a, b) => order.indexOf(a.condition) - order.indexOf(b.condition),
    );
    let rest = chain.tail ?? (chain.base ? text(chain.base) : undefined);
    if (rest && chain.base === ON && !chain.tail) rest = ON;
    for (let i = sorted.length - 1; i >= 0; i -= 1) {
      const rule = sorted[i] as ChainRule;
      rest = link(rule.condition, rule.value, rest);
    }
    if (rest !== undefined) next[field] = rest;
  }
  return next;
}

/**
 * A column `style` with the rule of `condition` replaced by another, in the same place in
 * the order (the new one is added in front, then moved down to where the old one was).
 */
export function styleWithReplacedRule(
  style: Record<string, unknown> | undefined,
  ref: string,
  condition: string,
  rule: { preset: RulePreset; look: RuleLook },
): Record<string, unknown> | undefined {
  const at = readRules(style, ref).rules.findIndex((r) => r.condition === condition);
  if (at < 0) return style;
  const newCondition = presetCondition(rule.preset, ref);
  let next = styleWithoutRule(style, ref, condition);
  // A condition that is already another rule's merges into it: nothing to place.
  if (readRules(next, ref).rules.some((r) => r.condition === newCondition))
    next = styleWithoutRule(next, ref, newCondition);
  next = styleWithRule(next, ref, rule);
  for (let i = 0; i < at; i += 1) next = styleWithMovedRule(next, ref, newCondition, 1);
  return next;
}

/** Remove a formula that is no rule chain (listed whole in the rules) from its field. */
export function styleWithoutTail(
  style: Record<string, unknown> | undefined,
  ref: string,
  field: RuleField,
): Record<string, unknown> | undefined {
  const formula = style?.[field];
  if (typeof formula !== "string") return style;
  const next: Record<string, unknown> = { ...style };
  const left = removeRule(formula, ref, parseChain(formula, ref).rules.length);
  if (left === undefined || left === "") delete next[field];
  else next[field] = left === ON ? true : left;
  return Object.keys(next).length ? next : undefined;
}

/** The plain-language name of a preset, for the rules list and the menu. */
export function describePreset(
  preset: RulePreset,
  say: {
    valid: string;
    invalid: string;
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
      return ["negative", "greater", "less", "equal", "empty", "duplicates", "invalid", "valid"];
    case "boolean":
      return ["checked", "unchecked", "empty", "invalid", "valid"];
    case "date":
    case "time":
    case "datetime":
      return ["empty", "duplicates", "invalid", "valid"];
    default:
      return ["equal", "contains", "empty", "duplicates", "invalid", "valid"];
  }
}

/** The look a one-click preset starts with: red text for negatives, a soft fill otherwise. */
export function defaultRuleLook(kind: RuleKind): RuleLook {
  switch (kind) {
    case "negative":
      return { color: "#cc0000" };
    case "checked":
    case "valid":
      return { fill: "#b6d7a8" };
    case "unchecked":
      return { fill: "#d9d9d9" };
    case "duplicates":
    case "invalid":
      return { fill: "#ea9999" };
    default:
      return { fill: "#ffe599" };
  }
}
