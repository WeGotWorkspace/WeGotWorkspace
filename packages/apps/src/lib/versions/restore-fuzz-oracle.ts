import { diffKeys } from "./restore-myers";
import type { FuzzUnit as Unit } from "./restore-fuzz";

/**
 * "Old version + offline edits", where that is well defined: a unit-level three-way merge.
 *   base   = the live document when the restore ran (C), units with Yjs identity
 *   ours   = the old version (V); a V unit keeps its id when C still has it, else it is new
 *   theirs = C + every offline peer's edits merged (the control run without a restore)
 * A unit changed on both sides, or both sides changing the same gap, is a conflict: then the
 * expectation is not defined and only the token checks apply.
 */
export function expectedMerge(base: Unit[], ours: Unit[], theirs: Unit[]): string[] | null {
  const baseIds = base.map((u) => u.id);
  const content = (units: Unit[]) => new Map(units.map((u) => [u.id, u.content]));
  const B = content(base);
  const O = content(ours);
  const T = content(theirs);
  // A unit one side removes while the other changes it is a conflict (also inside a hunk that
  // diff3 would otherwise take whole from the removing side).
  for (const [id, b] of B) {
    const o = O.get(id);
    const t = T.get(id);
    if (
      (o === undefined && t !== undefined && t !== b) ||
      (t === undefined && o !== undefined && o !== b)
    )
      return null;
  }
  const merged = diff3(
    baseIds,
    ours.map((u) => u.id),
    theirs.map((u) => u.id),
  );
  if (!merged) return null;
  const out: string[] = [];
  for (const id of merged) {
    const b = B.get(id);
    const o = O.get(id);
    const t = T.get(id);
    if (b === undefined) {
      out.push((o ?? t) as string);
      continue;
    }
    if (o === undefined || t === undefined) return null; // deleted on one side, kept on the other
    if (o === b) out.push(t);
    else if (t === b || t === o) out.push(o);
    else return null;
  }
  return out;
}

/** Classic diff3 over unique ids; null on a conflicting hunk. */
function diff3(base: string[], a: string[], b: string[]): string[] | null {
  const matchA = matches(base, a);
  const matchB = matches(base, b);
  const out: string[] = [];
  let i = 0;
  let ia = 0;
  let ib = 0;
  for (;;) {
    // Next base index stable in both.
    let k = i;
    while (k < base.length && !(matchA.has(k) && matchB.has(k))) k += 1;
    const ea = k < base.length ? (matchA.get(k) as number) : a.length;
    const eb = k < base.length ? (matchB.get(k) as number) : b.length;
    const hb = base.slice(i, k);
    const ha = a.slice(ia, ea);
    const hbb = b.slice(ib, eb);
    const same = (x: string[], y: string[]) =>
      x.length === y.length && x.every((v, n) => v === y[n]);
    if (same(ha, hb)) out.push(...hbb);
    else if (same(hbb, hb)) out.push(...ha);
    else if (same(ha, hbb)) out.push(...ha);
    else return null;
    if (k >= base.length) break;
    out.push(base[k] as string);
    i = k + 1;
    ia = ea + 1;
    ib = eb + 1;
  }
  return out;
}

function matches(base: string[], other: string[]): Map<number, number> {
  const runs = diffKeys(base, other);
  const m = new Map<number, number>();
  for (const r of runs)
    if (r.op === "equal") for (let k = 0; k < r.len; k += 1) m.set(r.a + k, r.b + k);
  return m;
}
