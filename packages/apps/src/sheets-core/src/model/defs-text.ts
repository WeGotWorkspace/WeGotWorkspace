/*
 * Defs (YCSV §3.4) as text for the constants panel, and back. A scalar is one field; a
 * mapping is one `key: label` per line; a list is one item per line. A value keeps its kind
 * when edited (a mapping stays a mapping), so the panel never turns a dropdown source into
 * a string by accident.
 */

export type DefKind = "scalar" | "mapping" | "list";

export type DefEntry = { name: string; kind: DefKind; text: string };

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const NUMBER = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)(e[+-]?\d+)?$/i;

export function defKind(value: unknown): DefKind {
  if (Array.isArray(value)) return "list";
  if (value && typeof value === "object") return "mapping";
  return "scalar";
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

/** A typed scalar: number, true/false, or text (a formula stays text: `=…`). */
export function parseScalar(text: string): string | number | boolean {
  const trimmed = text.trim();
  if (NUMBER.test(trimmed)) return Number(trimmed.replace(",", "."));
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  return text;
}

export function defToText(value: unknown): string {
  const kind = defKind(value);
  if (kind === "list") return (value as unknown[]).map(scalarText).join("\n");
  if (kind === "mapping")
    return Object.entries(value as Record<string, unknown>)
      .map(([key, label]) => `${key}: ${scalarText(label)}`)
      .join("\n");
  return scalarText(value);
}

export function textToDef(kind: DefKind, text: string): unknown {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  if (kind === "list") return lines.map((line) => parseScalar(line.trim()));
  if (kind === "mapping") {
    const out: Record<string, unknown> = {};
    for (const line of lines) {
      const at = line.indexOf(":");
      const key = (at < 0 ? line : line.slice(0, at)).trim();
      if (key) out[key] = at < 0 ? key : parseScalar(line.slice(at + 1).trim());
    }
    return out;
  }
  return parseScalar(text);
}

export function defEntries(defs: Record<string, unknown> | undefined): DefEntry[] {
  return Object.entries(defs ?? {}).map(([name, value]) => ({
    name,
    kind: defKind(value),
    text: defToText(value),
  }));
}

export type DefNameProblem = "empty" | "invalid" | "taken" | null;

/** Def names are bare identifiers, unique case-insensitively within their scope. */
export function defNameProblem(name: string, others: readonly string[]): DefNameProblem {
  const trimmed = name.trim();
  if (!trimmed) return "empty";
  if (!NAME.test(trimmed)) return "invalid";
  const key = trimmed.toLowerCase();
  return others.some((other) => other.toLowerCase() === key) ? "taken" : null;
}

/** "constant", "constant_2", … — the first name free in this scope. */
export function freeDefName(base: string, taken: readonly string[]): string {
  const lower = new Set(taken.map((name) => name.toLowerCase()));
  if (!lower.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) if (!lower.has(`${base}_${n}`.toLowerCase())) return `${base}_${n}`;
}

/** A def value as a plain record (anything else is no defs). */
export const plainDefs = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
