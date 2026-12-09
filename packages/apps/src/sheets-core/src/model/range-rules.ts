import type * as Y from "yjs";
import { HEADER_ROW } from "../formula/eval";
import { renameColumnRefs } from "../grid/shift";
import { toFileForm, toIdForm, type ColInfo } from "./id-refs";
import type { ColumnValidation, SheetView } from "./view";

/**
 * Spec §3.3.2 / §3.6: sheet-level `validate` rules, `{ at, …rule }`. In the doc `at` is kept
 * in the id form formulas use (`status@r_ab:status@r_cd`, or a bare ref for a whole column),
 * so a rule follows its rows and columns when they move, as a formula does. The file gets the
 * address form (`status1:status5`) back in `sheetToFile`.
 */
export type RangeRule = ColumnValidation & { at: string };

/** A rule as the grid uses it: a rectangle of indexes (`r1`..`r2` is Infinity-wide for a column). */
export type ResolvedRule = {
  at: string;
  rule: ColumnValidation;
  r1: number;
  r2: number;
  c1: number;
  c2: number;
};

export const VALIDATE_KEY = "validate";

const bare = /^[A-Za-z_À-ɏ][A-Za-z0-9_À-ɏ]*$/;
const quote = (ref: string) => (bare.test(ref) ? ref : `'${ref.replaceAll("'", "''")}'`);

/**
 * An entry the grid cannot apply (no `at`, an address that names nothing, a row past the data)
 * is kept as it was read and written back unchanged: spec §3.6 says it "is not applied", not
 * that it is removed. In the doc it carries `unapplied: true`, stripped again on write.
 */
const UNAPPLIED = "unapplied";

const isRule = (rule: unknown): rule is RangeRule =>
  Boolean(rule) &&
  typeof rule === "object" &&
  typeof (rule as RangeRule).at === "string" &&
  !(rule as Record<string, unknown>)[UNAPPLIED];

/** The rules the grid applies. */
export function readRangeRules(meta: Y.Map<unknown>): RangeRule[] {
  const raw = meta.get(VALIDATE_KEY);
  return Array.isArray(raw) ? raw.filter(isRule) : [];
}

/** Every stored entry, so an edit can write back the ones it does not touch. */
export function readAllRangeEntries(meta: Y.Map<unknown>): unknown[] {
  const raw = meta.get(VALIDATE_KEY);
  return Array.isArray(raw) ? raw : [];
}

/** Rewrite the rules the grid applies, keeping the unapplied entries where they were. */
export function writeRangeRules(meta: Y.Map<unknown>, rules: RangeRule[]): void {
  const keep = readAllRangeEntries(meta).filter((entry) => !isRule(entry));
  const next = [...rules, ...keep];
  if (next.length) meta.set(VALIDATE_KEY, next);
  else meta.delete(VALIDATE_KEY);
}

const ENDPOINT = /^(\$?)('(?:[^']|'')+'|[^@:']+)(?:@\$?([A-Za-z0-9_]+))?$/;
function splitAt(at: string): string[] {
  const parts: string[] = [];
  let inQuote = false;
  let from = 0;
  for (let i = 0; i < at.length; i += 1) {
    if (at[i] === "'") inQuote = !inQuote;
    else if (at[i] === ":" && !inQuote) {
      parts.push(at.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(at.slice(from));
  return parts;
}

/** Indexes of an id-form address, or null when a column or row it names is gone. */
export function resolveAt(
  at: string,
  colRefs: readonly string[],
  rowIndex: ReadonlyMap<string, number>,
): { r1: number; r2: number; c1: number; c2: number } | null {
  const parts = splitAt(at.startsWith("=") ? at.slice(1) : at);
  if (parts.length > 2) return null;
  const ends = parts.map((part) => {
    const m = ENDPOINT.exec(part);
    if (!m) return null;
    const ref = (m[2] as string).startsWith("'")
      ? (m[2] as string).slice(1, -1).replaceAll("''", "'")
      : (m[2] as string);
    const c = colRefs.findIndex((r) => r.toLowerCase() === ref.toLowerCase());
    if (c < 0) return null;
    if (m[3] === undefined) return { c, r: null as number | null };
    // The header row sits above the first data row (index -1), so it marks no data cell.
    const r = m[3] === HEADER_ROW ? -1 : rowIndex.get(m[3]);
    return r === undefined ? null : { c, r };
  });
  const a = ends[0];
  const b = ends[1] ?? a;
  if (!a || !b) return null;
  const whole = a.r === null && b.r === null;
  if (!whole && (a.r === null || b.r === null)) return null;
  return {
    c1: Math.min(a.c, b.c),
    c2: Math.max(a.c, b.c),
    r1: whole ? 0 : Math.min(a.r as number, b.r as number),
    r2: whole ? Number.POSITIVE_INFINITY : Math.max(a.r as number, b.r as number),
  };
}

export function resolveRangeRules(
  rules: readonly RangeRule[],
  colRefs: readonly string[],
  rowIndex: ReadonlyMap<string, number>,
): ResolvedRule[] {
  const out: ResolvedRule[] = [];
  for (const { at, ...rule } of rules) {
    const rect = resolveAt(at, colRefs, rowIndex);
    if (rect) out.push({ at, rule, ...rect });
  }
  return out;
}

/** The id-form address of a rectangle of cells (one cell, a range, or a whole column). */
export function addressOf(
  colRefs: readonly string[],
  rowIds: readonly string[],
  rect: { r1: number; r2: number; c1: number; c2: number },
): string | null {
  const ref1 = colRefs[rect.c1];
  const ref2 = colRefs[rect.c2];
  const row1 = rowIds[rect.r1];
  const row2 = rowIds[rect.r2];
  if (!ref1 || !ref2 || !row1 || !row2) return null;
  const a = `${quote(ref1)}@${row1}`;
  return a === `${quote(ref2)}@${row2}` ? a : `${a}:${quote(ref2)}@${row2}`;
}

/** The address with its corners in order (top-left first), so a moved row never reads `b2:b1`. */
function inOrder(
  at: string,
  cols: readonly ColInfo[],
  rowIds: readonly string[],
  rowIndex: ReadonlyMap<string, number>,
): string {
  const rect = resolveAt(
    at,
    cols.map((col) => col.ref),
    rowIndex,
  );
  if (!rect || rect.r2 === Number.POSITIVE_INFINITY) return at;
  return (
    addressOf(
      cols.map((col) => col.ref),
      rowIds,
      rect,
    ) ?? at
  );
}

/** File form of a rule list: addresses as the spec writes them; rules whose rows are gone drop. */
export function rulesToFile(
  rules: unknown,
  cols: ColInfo[],
  rowIds: string[],
  rowIndex?: ReadonlyMap<string, number>,
): RangeRule[] | undefined {
  if (!Array.isArray(rules)) return undefined;
  const out: RangeRule[] = [];
  for (const entry of rules as unknown[]) {
    if (!isRule(entry)) {
      // Not applied since it was read: written back as it came.
      if (entry && typeof entry === "object") {
        const { [UNAPPLIED]: _flag, ...rest } = entry as Record<string, unknown>;
        out.push(rest as RangeRule);
      }
      continue;
    }
    const rule = entry;
    // A rule that applied when read and lost its column or rows since is dropped.
    const index = rowIndex ?? new Map(rowIds.map((id, i) => [id, i] as const));
    if (
      !resolveAt(
        rule.at,
        cols.map((col) => col.ref),
        index,
      )
    )
      continue;
    const ordered = inOrder(rule.at, cols, rowIds, index);
    const at = toFileForm(`=${ordered}`, cols, rowIds, rowIndex).slice(1);
    if (at.includes("#REF!")) continue;
    out.push({ ...rule, at });
  }
  return out.length ? out : undefined;
}

/** The reverse, on read: a file's addresses become id-form so they follow moves. */
export function rulesToDoc(rules: unknown, cols: ColInfo[], rowIds: string[]): unknown {
  if (!Array.isArray(rules)) return rules;
  const colRefs = cols.map((col) => col.ref);
  const rowIndex = new Map(rowIds.map((id, i) => [id, i] as const));
  return rules.map((rule) => {
    if (!rule || typeof rule !== "object" || typeof (rule as RangeRule).at !== "string")
      return rule && typeof rule === "object" ? { ...rule, [UNAPPLIED]: true } : rule;
    const at = toIdForm(`=${(rule as RangeRule).at}`, cols, rowIds).slice(1);
    if (at.includes("#REF!") || !resolveAt(at, colRefs, rowIndex))
      return { ...(rule as RangeRule), [UNAPPLIED]: true };
    return { ...(rule as RangeRule), at };
  });
}

/** A column was renamed: the addresses that name it follow. */
export function renameInRules(meta: Y.Map<unknown>, from: string, to: string): void {
  const rules = readRangeRules(meta);
  if (!rules.length) return;
  const rename = { sheetId: "", from, to, home: true };
  let changed = false;
  const next = rules.map((rule) => {
    const at = renameColumnRefs(`=${rule.at}`, rename).slice(1);
    if (at === rule.at) return rule;
    changed = true;
    return { ...rule, at };
  });
  if (changed) writeRangeRules(meta, next);
}

/** Drop empty fields so a stored rule stays minimal. */
export function cleanRule(rule: ColumnValidation): ColumnValidation | undefined {
  const out: ColumnValidation = {};
  if (rule.required) out.required = true;
  const range = rule.range ?? {};
  const cleanRange: NonNullable<ColumnValidation["range"]> = {};
  if (range.min !== undefined) cleanRange.min = range.min;
  if (range.max !== undefined) cleanRange.max = range.max;
  if (range.integer) cleanRange.integer = true;
  if (Object.keys(cleanRange).length) out.range = cleanRange;
  if (rule.list && (typeof rule.list === "string" || rule.list.length)) {
    out.list = rule.list;
    if (rule.list_warn) out.list_warn = true;
    if (rule.list_arrow === false) out.list_arrow = false;
  }
  if (rule.pattern) out.pattern = rule.pattern;
  return Object.keys(out).length ? out : undefined;
}

/** The rules of one entry as short phrases, for the list in the sheet settings. */
export function ruleParts(rule: ColumnValidation): string[] {
  const parts: string[] = [];
  if (rule.required) parts.push("required");
  const { min, max, integer } = rule.range ?? {};
  if (min !== undefined || max !== undefined)
    parts.push(`${integer ? "whole numbers " : ""}${min ?? "…"} to ${max ?? "…"}`);
  else if (integer) parts.push("whole numbers");
  if (rule.list)
    parts.push(
      typeof rule.list === "string" ? `list ${rule.list}` : `one of ${rule.list.join(", ")}`,
    );
  if (rule.pattern) parts.push(`pattern ${rule.pattern}`);
  return parts;
}

/** An id-form address as the file writes it (`status1:status5`), for showing to people. */
export function addressText(
  at: string,
  cols: ColInfo[],
  rowIds: string[],
  rowIndex?: ReadonlyMap<string, number>,
): string {
  const index = rowIndex ?? new Map(rowIds.map((id, i) => [id, i] as const));
  return toFileForm(`=${inOrder(at, cols, rowIds, index)}`, cols, rowIds, rowIndex).slice(1);
}

/**
 * Rows are being deleted: a rule shrinks to the rows of its range that stay (its corner rows
 * may be the ones going), and goes when none stay. Call inside the delete's transaction.
 */
export function shrinkRulesForRows(
  meta: Y.Map<unknown>,
  order: readonly string[],
  gone: ReadonlySet<string>,
): void {
  const rules = readRangeRules(meta);
  let changed = false;
  const next: RangeRule[] = [];
  for (const rule of rules) {
    const ends = splitAt(rule.at).map((part) => ENDPOINT.exec(part));
    const anchors = ends.map((m) => m?.[3]);
    if (ends.some((m) => !m) || anchors.some((id) => id === undefined || id === HEADER_ROW)) {
      next.push(rule);
      continue;
    }
    const at = anchors.map((id) => order.indexOf(id as string));
    if (at.some((i) => i < 0) || !anchors.some((id) => gone.has(id as string))) {
      next.push(rule);
      continue;
    }
    const alive = order.slice(Math.min(...at), Math.max(...at) + 1).filter((id) => !gone.has(id));
    changed = true;
    if (!alive.length) continue;
    const first = alive[0] as string;
    const last = alive[alive.length - 1] as string;
    const col = (i: number) => `${ends[i]?.[1] ?? ""}${ends[i]?.[2]}`;
    const left = `${col(0)}@${first}`;
    const right = ends.length > 1 ? `${col(1)}@${last}` : null;
    next.push({ ...rule, at: right && right !== left ? `${left}:${right}` : left });
  }
  if (changed) writeRangeRules(meta, next);
}

/**
 * Columns are being deleted: a rule whose corner column goes moves onto the columns of its span
 * that stay, and goes when none stay. `order` is the column refs before the delete. Call inside
 * the delete's transaction, before the columns are removed.
 */
export function shrinkRulesForColumns(
  meta: Y.Map<unknown>,
  order: readonly string[],
  gone: ReadonlySet<string>,
): void {
  const lower = order.map((ref) => ref.toLowerCase());
  const goneLower = new Set([...gone].map((ref) => ref.toLowerCase()));
  const refOf = (m: RegExpExecArray) =>
    m[2]?.startsWith("'") ? m[2].slice(1, -1).replaceAll("''", "'") : (m[2] as string);
  let changed = false;
  const next: RangeRule[] = [];
  for (const rule of readRangeRules(meta)) {
    const ends = splitAt(rule.at).map((part) => ENDPOINT.exec(part));
    if (ends.some((m) => !m)) {
      next.push(rule);
      continue;
    }
    const found = ends.map((m) => lower.indexOf(refOf(m as RegExpExecArray).toLowerCase()));
    if (found.some((i) => i < 0) || !found.some((i) => goneLower.has(lower[i] as string))) {
      next.push(rule);
      continue;
    }
    changed = true;
    const alive = order
      .slice(Math.min(...found), Math.max(...found) + 1)
      .filter((ref) => !goneLower.has(ref.toLowerCase()));
    if (!alive.length) continue;
    const rowPart = (i: number) => (ends[i]?.[3] === undefined ? "" : `@${ends[i]?.[3]}`);
    const left = `${quote(alive[0] as string)}${rowPart(0)}`;
    const right = `${quote(alive[alive.length - 1] as string)}${rowPart(ends.length > 1 ? 1 : 0)}`;
    next.push({ ...rule, at: right !== left ? `${left}:${right}` : left });
  }
  if (changed) writeRangeRules(meta, next);
}

/** The sheet's range rules for the sheet settings list: address, range text and a summary. */
export function ruleItems(view: SheetView): { at: string; range: string; summary: string }[] {
  const cols = view.colRefs.map((ref, c) => ({ colId: view.colIds[c] as string, ref }));
  return readRangeRules(view.meta).map(({ at, ...rule }) => ({
    at,
    range: addressText(at, cols, view.rowIds, view.rowIndex),
    summary: ruleParts(rule).join(", "),
  }));
}
