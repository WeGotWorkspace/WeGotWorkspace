// In-page, paper "None" (no floats): the incremental page flow running live on every edit.
// Needs page-flow.iife.js (window.__PF). __live.start(geometry) measures the whole document once
// and places it; then each transaction re-measures only the changed top-level blocks (one read
// pass) and reflows from the first of them with the early stop. Costs are summed per edit.
window.__live = (() => {
  const S = { edits: 0, handlerMs: [], measureMs: [], reflowMs: [], visited: [], pagesTouched: [], log: [] };
  let flow, dom, geometry, scale = 1;
  const isAtomBox = (cs) =>
    /^(table|inline-table|flow-root|flex|inline-flex|grid|inline-grid|inline-block)$/.test(cs.display) ||
    (cs.overflowX !== "visible" && cs.overflowX !== "clip") || (cs.overflowY !== "visible" && cs.overflowY !== "clip");
  const inlineOnly = (el) => {
    for (const c of el.children) { const d = getComputedStyle(c).display; if (!d.startsWith("inline") && d !== "none" && d !== "contents") return false; }
    return true;
  };
  const range = document.createRange();
  function atomsOf(el, out, top) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.position === "absolute" || cs.position === "fixed") return out;
    const r = el.getBoundingClientRect();
    const Y = (y) => (y - top) / scale;
    if (isAtomBox(cs) || el.tagName === "IMG" || el.tagName === "HR") { if (r.height > 0) out.push({ top: Y(r.top), bottom: Y(r.bottom), box: true }); return out; }
    if (cs.display === "contents") { for (const c of el.children) atomsOf(c, out, top); return out; }
    if (inlineOnly(el)) {
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((x) => x.height > 0).sort((a, b) => a.top - b.top);
      const lines = [];
      for (const x of rects) { const last = lines.at(-1); if (last && x.top < last[1] - 1) { last[0] = Math.min(last[0], x.top); last[1] = Math.max(last[1], x.bottom); } else lines.push([x.top, x.bottom]); }
      if (!lines.length) { if (r.height > 0) out.push({ top: Y(r.top), bottom: Y(r.bottom), box: true }); return out; }
      const ct = r.top + (parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop)) * scale;
      const cb = r.bottom - (parseFloat(cs.borderBottomWidth) + parseFloat(cs.paddingBottom)) * scale;
      for (let i = 0; i < lines.length; i++) out.push({ top: Y(i === 0 ? ct : (lines[i - 1][1] + lines[i][0]) / 2), bottom: Y(i === lines.length - 1 ? cb : (lines[i][1] + lines[i + 1][0]) / 2), box: false });
      return out;
    }
    for (const c of el.children) atomsOf(c, out, top);
    return out;
  }
  /** Geometry of top-level blocks [from, to) in one read pass; gaps from the block before. */
  function measure(from, to) {
    const kids = dom.children;
    const rects = [];
    for (let i = Math.max(0, from - 1); i < to; i++) rects[i] = kids[i].getBoundingClientRect();
    const out = [];
    for (let i = from; i < to; i++) {
      const r = rects[i];
      const atoms = atomsOf(kids[i], [], r.top).map((a) => ({ top: a.top, bottom: a.bottom }));
      const prevBottom = i > 0 ? rects[i - 1].bottom : dom.getBoundingClientRect().top + parseFloat(getComputedStyle(dom).paddingTop) * scale;
      const box = atoms.length === 1 && Math.abs(atoms[0].top) < 0.5 && Math.abs(atoms[0].bottom - r.height / scale) < 0.5;
      out.push({ gapBefore: (r.top - prevBottom) / scale, height: r.height / scale, atoms, wholeBox: box });
    }
    return out;
  }
  function start(g) {
    geometry = g;
    dom = document.querySelector(".ProseMirror");
    const editor = dom.editor;
    scale = parseFloat(dom.style.getPropertyValue("--text-editor-fit-scale")) > 0 ? parseFloat(dom.style.getPropertyValue("--text-editor-fit-scale")) : 1;
    if (dom.children.length !== editor.state.doc.childCount) return { error: `dom children ${dom.children.length} != blocks ${editor.state.doc.childCount}` };
    const t0 = performance.now();
    const blocks = measure(0, dom.children.length);
    const t1 = performance.now();
    flow = new window.__PF.PageFlow(geometry);
    flow.setBlocks(blocks);
    const t2 = performance.now();
    editor.on("transaction", ({ transaction: tr }) => {
      if (!tr.docChanged) return;
      const h0 = performance.now();
      const a = tr.before.content, b = tr.doc.content;
      const start = a.findDiffStart(b);
      if (start == null) return;
      const end = a.findDiffEnd(b);
      const from = b.findIndex(start).index;
      const oldEnd = a.findIndex(Math.max(start, end.a - 1)).index + 1;
      const newEnd = b.findIndex(Math.max(start, end.b - 1)).index + 1;
      const m0 = performance.now();
      const changed = measure(from, newEnd);
      const m1 = performance.now();
      const r = flow.replace(from, oldEnd - from, changed);
      const m2 = performance.now();
      S.edits++;
      S.measureMs.push(m1 - m0); S.reflowMs.push(m2 - m1); S.handlerMs.push(m2 - h0); S.visited.push(r.visited);
      S.pagesTouched.push(r.firstChanged < 0 ? 0 : flow.pagesOf(r.lastChanged)[1] - flow.pagesOf(r.firstChanged)[0] + 1);
    });
    return { blocks: blocks.length, fullMeasureMs: Math.round(t1 - t0), fullPlaceMs: +(t2 - t1).toFixed(1), pageCount: flow.pageCount, breaks: flow.breaks().length };
  }
  const p = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(q / 100 * s.length))].toFixed(2); };
  function take() {
    const r = { edits: S.edits, handlerP50: p(S.handlerMs, 50), handlerP95: p(S.handlerMs, 95), measureP50: p(S.measureMs, 50), reflowP50: p(S.reflowMs, 50), reflowMax: p(S.reflowMs, 100), visitedP50: p(S.visited, 50), visitedMax: p(S.visited, 100), pagesTouchedP50: p(S.pagesTouched, 50), pagesTouchedMax: p(S.pagesTouched, 100) };
    for (const k of ["handlerMs", "measureMs", "reflowMs", "visited", "pagesTouched"]) S[k] = [];
    S.edits = 0;
    return r;
  }
  return { start, take };
})();
