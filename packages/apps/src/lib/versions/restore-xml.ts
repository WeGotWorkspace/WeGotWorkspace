import * as Y from "yjs";
import { diffKeys, type Run } from "./restore-myers";

/**
 * The identity restore for an editor tree (Docs and plain text; spec § Restore in an open
 * editor, ported from the restore spike's strategy (b)).
 *
 * `restoreXmlFragment` turns the live fragment into the target fragment with minimal edits,
 * so every block and word that did not change keeps its Yjs item and an offline peer's edits
 * to it merge normally:
 *
 * 1. Children of each container are compared by a canonical content key (Myers).
 * 2. In each changed gap, current and target blocks of the same type are paired by an
 *    order-preserving alignment that maximises word overlap; any same-type pair may be
 *    edited in place (the spike's threshold 0: fewer runs lose offline typing).
 * 3. Paired blocks: attributes set, children recursed. Text: a word-level diff, and a word
 *    whose only change is a mark gets a `format`.
 * 4. Unpaired current blocks are deleted; unpaired target blocks are inserted as deep clones.
 *
 * Runs inside the caller's transaction; it never opens one itself.
 */
export type XmlRestoreStats = {
  keptBlocks: number;
  editedBlocks: number;
  insertedBlocks: number;
  deletedBlocks: number;
};

type Node = Y.XmlElement | Y.XmlText;
type DeltaOp = { insert: unknown; attributes?: Record<string, unknown> };

export function restoreXmlFragment(current: Y.XmlFragment, target: Y.XmlFragment): XmlRestoreStats {
  const stats: XmlRestoreStats = {
    keptBlocks: 0,
    editedBlocks: 0,
    insertedBlocks: 0,
    deletedBlocks: 0,
  };
  syncChildren(current, target, stats, 0);
  return stats;
}

/** Deep, order-stable content key of a node (element name, attributes, children, text delta). */
export function canonicalXml(node: Y.XmlElement | Y.XmlText | Y.XmlFragment): string {
  if (node instanceof Y.XmlText) {
    // Adjacent runs with equal attributes are one run (a no-op format marker can split them).
    const ops: DeltaOp[] = [];
    for (const op of node.toDelta() as DeltaOp[]) {
      const last = ops.at(-1);
      if (
        last &&
        typeof last.insert === "string" &&
        typeof op.insert === "string" &&
        JSON.stringify(last.attributes ?? {}) === JSON.stringify(op.attributes ?? {})
      )
        last.insert += op.insert;
      else ops.push({ ...op });
    }
    return JSON.stringify(ops);
  }
  const attrs = node instanceof Y.XmlElement ? node.getAttributes() : {};
  const keys = Object.keys(attrs).sort();
  const head =
    node instanceof Y.XmlElement
      ? `<${node.nodeName}${keys.map((k) => ` ${k}=${JSON.stringify(attrs[k])}`).join("")}>`
      : "<#>";
  return (
    head +
    node
      .toArray()
      .map((child) => canonicalXml(child as Node))
      .join("") +
    "</>"
  );
}

const textOf = (t: Y.XmlText): string =>
  (t.toDelta() as DeltaOp[]).map((op) => (typeof op.insert === "string" ? op.insert : "")).join("");

function words(node: Node): string[] {
  if (node instanceof Y.XmlText) return textOf(node).split(/\s+/).filter(Boolean);
  return node.toArray().flatMap((child) => words(child as Node));
}

function similarity(wa: Set<string>, wb: Set<string>): number {
  if (wa.size === 0 && wb.size === 0) return 1;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common += 1;
  return common / (wa.size + wb.size - common);
}

const compatible = (a: Node, b: Node): boolean =>
  (a instanceof Y.XmlText && b instanceof Y.XmlText) ||
  (a instanceof Y.XmlElement && b instanceof Y.XmlElement && a.nodeName === b.nodeName);

function syncAttributes(cur: Y.XmlElement, tgt: Y.XmlElement): void {
  const want = tgt.getAttributes();
  const have = cur.getAttributes();
  for (const key of Object.keys(have)) if (!(key in want)) cur.removeAttribute(key);
  for (const [key, value] of Object.entries(want))
    if (JSON.stringify(have[key]) !== JSON.stringify(value)) cur.setAttribute(key, value as string);
}

/** Consecutive non-equal runs from `start`: the current and target nodes of one gap. */
function gapAt(
  runs: Run[],
  start: number,
  curKids: Node[],
  tgtKids: Node[],
): { dels: Node[]; ins: Node[]; next: number } {
  const dels: Node[] = [];
  const ins: Node[] = [];
  let i = start;
  while (i < runs.length && (runs[i] as Run).op !== "equal") {
    const r = runs[i] as Run;
    if (r.op === "delete") dels.push(...curKids.slice(r.a, r.a + r.len));
    else ins.push(...tgtKids.slice(r.b, r.b + r.len));
    i += 1;
  }
  return { dels, ins, next: i };
}

function syncChildren(
  cur: Y.XmlFragment | Y.XmlElement,
  tgt: Y.XmlFragment | Y.XmlElement,
  stats: XmlRestoreStats,
  depth: number,
): void {
  const top = depth === 0;
  const curKids = cur.toArray() as Node[];
  const tgtKids = tgt.toArray() as Node[];
  const runs = diffKeys(curKids.map(canonicalXml), tgtKids.map(canonicalXml));
  let idx = 0; // live index into cur
  let i = 0;
  while (i < runs.length) {
    const run = runs[i] as Run;
    if (run.op === "equal") {
      idx += run.len;
      if (top) stats.keptBlocks += run.len;
      i += 1;
      continue;
    }
    const { dels, ins, next } = gapAt(runs, i, curKids, tgtKids);
    i = next;
    const pairOf = alignGap(dels, ins);
    let d = 0;
    ins.forEach((t, ti) => {
      const p = pairOf[ti] as number;
      if (p < 0) {
        cur.insert(idx, [t.clone() as Node]);
        idx += 1;
        if (top) stats.insertedBlocks += 1;
        return;
      }
      if (p > d) {
        cur.delete(idx, p - d);
        if (top) stats.deletedBlocks += p - d;
      }
      const c = dels[p] as Node;
      if (c instanceof Y.XmlText) syncText(c, t as Y.XmlText);
      else {
        syncAttributes(c, t as Y.XmlElement);
        syncChildren(c, t as Y.XmlElement, stats, depth + 1);
      }
      if (top) stats.editedBlocks += 1;
      idx += 1;
      d = p + 1;
    });
    if (d < dels.length) {
      cur.delete(idx, dels.length - d);
      if (top) stats.deletedBlocks += dels.length - d;
    }
  }
}

/**
 * For each target node of a gap, the index of the current node it updates (or -1).
 * Monotonic; maximises total word overlap, and every compatible pair scores a little, so a
 * rewritten block is edited in place rather than replaced.
 */
const MAX_ALIGN_CELLS = 250_000;

function alignGap(dels: Node[], ins: Node[]): number[] {
  const n = dels.length;
  const m = ins.length;
  // The DP is n·m cells; a huge rewritten gap is replaced rather than paired.
  if (n * m > MAX_ALIGN_CELLS) return new Array<number>(m).fill(-1);
  const delWords = dels.map((c) => (c instanceof Y.XmlText ? null : new Set(words(c))));
  const insWords = ins.map((t) => (t instanceof Y.XmlText ? null : new Set(words(t))));
  const score = (i: number, j: number): number => {
    const c = dels[i] as Node;
    const t = ins[j] as Node;
    if (!compatible(c, t)) return -1;
    return (
      (c instanceof Y.XmlText
        ? 1
        : similarity(delWords[i] as Set<string>, insWords[j] as Set<string>)) + 0.01
    );
  };
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1) {
      const sc = score(i, j);
      const row = best[i] as number[];
      row[j] = Math.max(
        (best[i + 1] as number[])[j] as number,
        row[j + 1] as number,
        sc < 0 ? -Infinity : sc + ((best[i + 1] as number[])[j + 1] as number),
      );
    }
  const out = new Array<number>(m).fill(-1);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const sc = score(i, j);
    const here = (best[i] as number[])[j] as number;
    if (sc >= 0 && here === sc + ((best[i + 1] as number[])[j + 1] as number)) {
      out[j] = i;
      i += 1;
      j += 1;
    } else if (here === (best[i + 1] as number[])[j]) i += 1;
    else j += 1;
  }
  return out;
}

type Token = { text: string; attrs: Record<string, unknown> };

function tokens(t: Y.XmlText): Token[] {
  const out: Token[] = [];
  for (const op of t.toDelta() as DeltaOp[]) {
    if (typeof op.insert !== "string") continue;
    for (const piece of op.insert.split(/(\s+)/))
      if (piece) out.push({ text: piece, attrs: op.attributes ?? {} });
  }
  return out;
}

/**
 * Diff keys of a token run. Whitespace is keyed with the word before it, so a space matches
 * only a space after the same word: otherwise Myers may keep the spaces and re-insert a word
 * (same edit count), and an offline peer's split or join of that word then shows it twice.
 */
function tokenKeys(run: readonly Token[]): string[] {
  let prev = "";
  return run.map((t) => {
    if (/\S/.test(t.text)) {
      prev = t.text;
      return t.text;
    }
    return `\u0000${t.text}\u0000${prev}`;
  });
}

/** Word-level diff of one text node: unchanged words keep their items; a changed mark is a format. */
function syncText(cur: Y.XmlText, tgt: Y.XmlText): void {
  const a = tokens(cur);
  const b = tokens(tgt);
  const runs = diffKeys(tokenKeys(a), tokenKeys(b));
  let pos = 0;
  for (const r of runs) {
    if (r.op === "equal") {
      for (let k = 0; k < r.len; k += 1) {
        const x = a[r.a + k] as Token;
        const y = b[r.b + k] as Token;
        if (JSON.stringify(x.attrs) !== JSON.stringify(y.attrs)) {
          const change: Record<string, unknown> = { ...y.attrs };
          for (const key of Object.keys(x.attrs)) if (!(key in y.attrs)) change[key] = null;
          cur.format(pos, x.text.length, change);
        }
        pos += x.text.length;
      }
    } else if (r.op === "delete") {
      cur.delete(
        pos,
        a.slice(r.a, r.a + r.len).reduce((sum, t) => sum + t.text.length, 0),
      );
    } else {
      for (const t of b.slice(r.b, r.b + r.len)) {
        cur.insert(pos, t.text, { ...t.attrs });
        pos += t.text.length;
      }
    }
  }
}
