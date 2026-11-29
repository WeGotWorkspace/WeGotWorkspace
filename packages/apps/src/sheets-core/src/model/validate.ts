import type { ColumnValidation } from "./view";

/**
 * Spec §3.3.2: does a cell's value break its column's `validate` rules? Returns the first
 * problem as a short sentence, or null. The renderer decides how to show it (spec: "error
 * presentation is renderer-defined"); the grid marks the cell and says why, it does not block.
 *
 * `value` is what the cell shows: a literal, or a formula's result (an error result is the
 * formula's problem, not a validation one). A `list` that is a range formula
 * (`=categorieën!id1:id3`) is not checked yet.
 */
export function validationProblem(
  value: unknown,
  rule: ColumnValidation | undefined,
  defs: Record<string, unknown>,
): string | null {
  if (!rule) return null;
  if (typeof value === "string" && value.startsWith("#")) return null;
  const text = value === undefined || value === null ? "" : String(value).trim();
  if (text === "") return rule.required ? "A value is required." : null;

  const range = rule.range;
  if (range && (range.min !== undefined || range.max !== undefined || range.integer)) {
    const n = typeof value === "number" ? value : Number(text);
    if (!Number.isFinite(n)) return "Use a number.";
    if (range.integer && !Number.isInteger(n)) return "Use a whole number.";
    if (range.min !== undefined && n < range.min) return `Use ${range.min} or more.`;
    if (range.max !== undefined && n > range.max) return `Use ${range.max} or less.`;
  }

  const allowed = listValues(rule.list, defs);
  if (allowed && !allowed.includes(text)) {
    const shown = allowed.slice(0, 5).join(", ");
    return `Choose one of: ${shown}${allowed.length > 5 ? ", …" : ""}.`;
  }

  if (rule.pattern) {
    let re: RegExp | null = null;
    try {
      re = new RegExp(rule.pattern);
    } catch {
      re = null; // A broken pattern is the column's problem; settings shows it.
    }
    if (re && !re.test(text)) return "Does not match the column's pattern.";
  }
  return null;
}

/** The values a `list` allows: an array, or a def by name (a mapping's keys, a list's items). */
export function listValues(
  list: ColumnValidation["list"],
  defs: Record<string, unknown>,
): string[] | null {
  if (Array.isArray(list)) return list.map((item) => String(item));
  if (typeof list !== "string" || list === "" || list.startsWith("=")) return null;
  const def = list.split(".").reduce<unknown>((at, key) => {
    return at && typeof at === "object" ? (at as Record<string, unknown>)[key] : undefined;
  }, defs);
  if (Array.isArray(def)) return def.map((item) => String(item));
  if (def && typeof def === "object") return Object.keys(def);
  return null;
}
