import type { FileVersionEditOp, FileVersionEditScript } from "@/lib/versions/types";
import { VERSION_LIMITS } from "@/lib/versions/types";

/**
 * Line diff and applier of the version history edit script (Epic #2399, spec
 * § Edit script format): a TS port of the PHP `LineDiff` and `EditScript`
 * (`packages/api/app/Services/Versions/`). Both must produce the same script
 * op for op; `packages/api/tests/fixtures/versions/line-diff-vectors.json`
 * holds the shared conformance vectors.
 *
 * The algorithm is a linear-space Myers diff (divide and conquer on the middle
 * snake) over interned line ids, with common prefix and suffix trimmed, an
 * edit cap and a time budget. Content is split after every LF; each line keeps
 * its terminator, so CRLF round-trips; a last segment without LF is a line
 * without a terminator; an empty text has zero lines. LF is one byte in UTF-8
 * and never part of a multi-byte sequence, so splitting a JS string on "\n"
 * gives the same lines as splitting the bytes.
 */

export type LineDiffOptions = {
  /** Above this many edited lines (deleted + inserted), no script. */
  maxEdits?: number;
  /** Either side over this many UTF-8 bytes: no script, no diff run. */
  maxDiffBytes?: number;
  /** Time budget; over it, no script. */
  budgetMs?: number;
};

/** One hunk against the base lines: [baseStart, deleteCount, insertedLines]. */
type Hunk = [number, number, string[]];

/** Matched run: [aStart, bStart, length]. */
type Match = [number, number, number];

class LineDiffOverBudget extends Error {}

/** Thrown by {@link applyEditScript} for a script the strict applier refuses. */
export class InvalidEditScriptError extends Error {
  constructor(
    message: string,
    readonly tooLarge = false,
  ) {
    super(message);
  }
}

const textEncoder = new TextEncoder();

/** UTF-8 byte length of a string, without allocating its bytes. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** The lines of a text, each with its LF terminator (spec § Edit script format). */
export function splitLines(content: string): string[] {
  const out: string[] = [];
  let pos = 0;
  while (pos < content.length) {
    const nl = content.indexOf("\n", pos);
    if (nl === -1) {
      out.push(content.slice(pos));
      break;
    }
    out.push(content.slice(pos, nl + 1));
    pos = nl + 1;
  }
  return out;
}

/**
 * The edit script that turns `base` into `target`, or null when the edit
 * count passes `maxEdits`, the time budget runs out, or either side is over
 * `maxDiffBytes`. The caller then sends the whole text instead.
 */
export function lineDiffScript(
  base: string,
  target: string,
  options: LineDiffOptions = {},
): FileVersionEditScript | null {
  const maxEdits = options.maxEdits ?? VERSION_LIMITS.DIFF_EDIT_CAP;
  const maxBytes = options.maxDiffBytes ?? VERSION_LIMITS.MAX_DIFF_BYTES;
  const budgetMs = options.budgetMs ?? VERSION_LIMITS.DIFF_BUDGET_MS;
  if (utf8ByteLength(base) > maxBytes || utf8ByteLength(target) > maxBytes) return null;

  const ids = new Map<string, number>();
  const intern = (lines: string[]): number[] =>
    lines.map((line) => {
      let id = ids.get(line);
      if (id === undefined) {
        id = ids.size;
        ids.set(line, id);
      }
      return id;
    });
  const baseLines = splitLines(base);
  const targetLines = splitLines(target);
  const search = new MyersSearch(intern(baseLines), intern(targetLines), budgetMs);
  ids.clear();
  const hunks = search.run(maxEdits, targetLines);
  if (hunks === null || editCount(hunks) > maxEdits) return null;
  return scriptFromHunks(hunks, baseLines.length);
}

function editCount(hunks: Hunk[]): number {
  let d = 0;
  for (const [, del, ins] of hunks) d += del + ins.length;
  return d;
}

function scriptFromHunks(hunks: Hunk[], baseLineCount: number): FileVersionEditScript {
  const ops: FileVersionEditOp[] = [];
  const count = (type: "k" | "d", n: number) => {
    const last = ops[ops.length - 1];
    if (last && last[0] === type) {
      (last as ["k" | "d", number])[1] += n;
      return;
    }
    ops.push([type, n]);
  };
  let pos = 0;
  for (const [start, del, ins] of hunks) {
    if (start > pos) count("k", start - pos);
    if (del > 0) count("d", del);
    if (ins.length > 0) {
      const last = ops[ops.length - 1];
      if (last && last[0] === "i") (last as ["i", string[]])[1].push(...ins);
      else ops.push(["i", [...ins]]);
    }
    pos = start + del;
  }
  if (baseLineCount > pos) count("k", baseLineCount - pos);
  return { v: 1, ops };
}

/** The search state of one diff (port of the PHP `LineDiff` instance). */
class MyersSearch {
  private readonly matches: Match[] = [];
  private deadline = 0;
  private calls = 0;

  constructor(
    private readonly a: number[],
    private readonly b: number[],
    private readonly budgetMs: number,
  ) {}

  run(maxEdits: number, targetLines: string[]): Hunk[] | null {
    this.deadline = now() + this.budgetMs;
    try {
      this.solve(0, this.a.length, 0, this.b.length, maxEdits);
    } catch (error) {
      if (error instanceof LineDiffOverBudget) return null;
      throw error;
    }
    return this.collect(targetLines);
  }

  private solve(aLoIn: number, aHiIn: number, bLoIn: number, bHiIn: number, dBound: number): void {
    const { a, b } = this;
    let aLo = aLoIn;
    let aHi = aHiIn;
    let bLo = bLoIn;
    let bHi = bHiIn;
    const start = aLo;
    const bStart = bLo;
    while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) {
      aLo++;
      bLo++;
    }
    if (aLo > start) this.matches.push([start, bStart, aLo - start]);
    const end = aHi;
    while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) {
      aHi--;
      bHi--;
    }
    const suffix = end - aHi;

    if (aLo < aHi && bLo < bHi) {
      const [x, y, u, v, d] = this.middleSnake(aLo, aHi, bLo, bHi, dBound);
      this.solve(aLo, x, bLo, y, d);
      if (u > x) this.matches.push([x, y, u - x]);
      this.solve(u, aHi, v, bHi, d);
    }

    if (suffix > 0) this.matches.push([aHi, bHi, suffix]);
  }

  /** [x, y, u, v, halfD]: the middle snake in absolute coordinates. */
  private middleSnake(
    aLo: number,
    aHi: number,
    bLo: number,
    bHi: number,
    dBound: number,
  ): [number, number, number, number, number] {
    if ((++this.calls & 63) === 0 && now() > this.deadline) throw new LineDiffOverBudget();
    const { a, b } = this;
    const n = aHi - aLo;
    const m = bHi - bLo;
    const delta = n - m;
    const odd = (delta & 1) !== 0;
    const lim = Math.min(Math.floor((n + m + 1) / 2), Math.floor((dBound + 1) / 2));
    const off = lim + 1;
    const vf = new Int32Array(2 * lim + 3);
    const vb = new Int32Array(2 * lim + 3);

    for (let d = 0; d <= lim; d++) {
      if ((d & 255) === 255 && now() > this.deadline) throw new LineDiffOverBudget();
      for (let k = -d; k <= d; k += 2) {
        let x =
          k === -d || (k !== d && vf[off + k - 1]! < vf[off + k + 1]!)
            ? vf[off + k + 1]!
            : vf[off + k - 1]! + 1;
        let y = x - k;
        const sx = x;
        while (x < n && y < m && a[aLo + x] === b[bLo + y]) {
          x++;
          y++;
        }
        vf[off + k] = x;
        if (odd) {
          const kr = delta - k;
          if (kr >= 1 - d && kr <= d - 1 && x + vb[off + kr]! >= n) {
            return [aLo + sx, bLo + sx - k, aLo + x, bLo + y, d];
          }
        }
      }
      for (let k = -d; k <= d; k += 2) {
        let x =
          k === -d || (k !== d && vb[off + k - 1]! < vb[off + k + 1]!)
            ? vb[off + k + 1]!
            : vb[off + k - 1]! + 1;
        let y = x - k;
        const sx = x;
        while (x < n && y < m && a[aHi - 1 - x] === b[bHi - 1 - y]) {
          x++;
          y++;
        }
        vb[off + k] = x;
        if (!odd) {
          const kf = delta - k;
          if (kf >= -d && kf <= d && n <= vf[off + kf]! + x) {
            return [aHi - x, bHi - (x - k), aHi - sx, bHi - (sx - k), d];
          }
        }
      }
    }
    throw new LineDiffOverBudget();
  }

  private collect(targetLines: string[]): Hunk[] {
    const hunks: Hunk[] = [];
    let ai = 0;
    let bi = 0;
    this.matches.push([this.a.length, this.b.length, 0]);
    for (const [as, bs, len] of this.matches) {
      if (as > ai || bs > bi) {
        hunks.push([ai, as - ai, bs > bi ? targetLines.slice(bi, bs) : []]);
      }
      ai = as + len;
      bi = bs + len;
    }
    return hunks;
  }
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/**
 * Applies a script strictly, as the PHP `EditScript::apply` does: positive
 * integer counts, non-empty inserts of non-empty lines, LF only at a line's
 * end, only the last result line without LF, no two adjacent ops of one type,
 * every base line consumed. Stops once the output passes `maxOutputBytes`.
 */
export function applyEditScript(
  base: string,
  script: unknown,
  maxOutputBytes = Number.POSITIVE_INFINITY,
): string {
  if (!isScriptHeader(script)) {
    throw new InvalidEditScriptError('The script header is not {"v":1,"ops":[…]}.');
  }
  const a = splitLines(base);
  const out: string[] = [];
  let outBytes = 0;
  let pos = 0;
  let prev: string | null = null;
  let endedWithoutLf = false;
  const grow = (text: string) => {
    out.push(text);
    if (Number.isFinite(maxOutputBytes)) {
      outBytes += utf8ByteLength(text);
      if (outBytes > maxOutputBytes) {
        throw new InvalidEditScriptError("The result passes the size limit.", true);
      }
    }
  };
  for (const op of script.ops) {
    if (!Array.isArray(op) || op.length !== 2 || !["k", "d", "i"].includes(op[0] as string)) {
      throw new InvalidEditScriptError("An op is not k, d or i.");
    }
    const [type, arg] = op as [string, unknown];
    if (type === prev) throw new InvalidEditScriptError("Two adjacent ops have the same type.");
    prev = type;
    if (type === "i") {
      if (!Array.isArray(arg) || arg.length === 0) {
        throw new InvalidEditScriptError("An insert carries no lines.");
      }
      for (const line of arg) {
        if (endedWithoutLf) throw new InvalidEditScriptError("A line follows a line without LF.");
        if (typeof line !== "string" || line === "") {
          throw new InvalidEditScriptError("An inserted line is empty.");
        }
        const lf = line.indexOf("\n");
        if (lf !== -1 && lf !== line.length - 1) {
          throw new InvalidEditScriptError("An inserted line has LF inside it.");
        }
        endedWithoutLf = lf === -1;
        grow(line);
      }
      continue;
    }
    if (typeof arg !== "number" || !Number.isInteger(arg) || arg < 1) {
      throw new InvalidEditScriptError("A count is not a positive integer.");
    }
    if (pos + arg > a.length) {
      throw new InvalidEditScriptError("A count runs past the end of the base.");
    }
    if (type === "k") {
      if (endedWithoutLf) throw new InvalidEditScriptError("A line follows a line without LF.");
      for (let i = pos; i < pos + arg; i++) grow(a[i]!);
      endedWithoutLf = !a[pos + arg - 1]!.endsWith("\n");
    }
    pos += arg;
  }
  if (pos !== a.length) {
    throw new InvalidEditScriptError("The script does not consume every base line.");
  }
  return out.join("");
}

function isScriptHeader(script: unknown): script is { v: 1; ops: unknown[] } {
  if (typeof script !== "object" || script === null || Array.isArray(script)) return false;
  const value = script as { v?: unknown; ops?: unknown };
  return value.v === 1 && Array.isArray(value.ops);
}

/** Hex sha256 of a text's UTF-8 bytes, as the server hashes content. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
