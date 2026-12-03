/**
 * Myers O((N+M)D) diff over arrays of keys (strings), common prefix/suffix trimmed.
 * Returns an edit script of runs. Used for blocks (by canonical content), words and rows.
 */
export type Run = { op: "equal" | "delete" | "insert"; a: number; b: number; len: number };

export function diffKeys(a: readonly string[], b: readonly string[]): Run[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  )
    suf += 1;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const middle = myers(A, B);
  const runs: Run[] = [];
  const push = (op: Run["op"], ai: number, bi: number, len: number) => {
    if (len === 0) return;
    const last = runs.at(-1);
    if (
      last &&
      last.op === op &&
      last.a + (op === "insert" ? 0 : last.len) === ai &&
      last.b + (op === "delete" ? 0 : last.len) === bi
    ) {
      last.len += len;
      return;
    }
    runs.push({ op, a: ai, b: bi, len });
  };
  push("equal", 0, 0, pre);
  for (const r of middle) push(r.op, r.a + pre, r.b + pre, r.len);
  push("equal", a.length - suf, b.length - suf, suf);
  return runs;
}

/** Edit distance above which the middle is replaced wholesale (memory is O(D²) for the trace). */
const MAX_EDIT_DISTANCE = 2000;

function myers(a: readonly string[], b: readonly string[]): Run[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m ? [{ op: "insert", a: 0, b: 0, len: m }] : [];
  if (m === 0) return [{ op: "delete", a: 0, b: 0, len: n }];
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 4);
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d += 1) {
    if (d > MAX_EDIT_DISTANCE)
      return [
        { op: "delete", a: 0, b: 0, len: n },
        { op: "insert", a: n, b: 0, len: m },
      ];
    // Only diagonals -d-1..d+1 are read back, so keep that window.
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && (v[off + k - 1] as number) < (v[off + k + 1] as number))
          ? (v[off + k + 1] as number)
          : (v[off + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  // Backtrack.
  const ops: Run[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d -= 1) {
    const vd = trace[d] as Int32Array;
    const k = x - y;
    const prevK =
      k === -d || (k !== d && (vd[k + d] as number) < (vd[k + d + 2] as number)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : (vd[prevK + d + 1] as number);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ op: "equal", a: x - 1, b: y - 1, len: 1 });
      x -= 1;
      y -= 1;
    }
    if (d === 0) break;
    if (x === prevX) ops.push({ op: "insert", a: x, b: prevY, len: 1 });
    else ops.push({ op: "delete", a: prevX, b: y, len: 1 });
    x = prevX;
    y = prevY;
  }
  ops.reverse();
  // Merge single-step runs.
  const out: Run[] = [];
  for (const r of ops) {
    const last = out.at(-1);
    if (
      last &&
      last.op === r.op &&
      last.a + (r.op === "insert" ? 0 : last.len) === r.a &&
      last.b + (r.op === "delete" ? 0 : last.len) === r.b
    )
      last.len += 1;
    else out.push({ ...r });
  }
  return out;
}
