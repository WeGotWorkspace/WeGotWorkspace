// In-page: breaks as data. Runs in the settled A4 editor (base build).
// 1. Reference: the float layout's breaks (same method as breaks.mjs).
// 2. Hide the library's float pages, measure the unpaginated flow once: per top-level block a
//    list of atoms (line boxes, or whole boxes that keep their own layout).
// 3. Compute breaks in JS from the atoms and the page bands; report per block [pageTop, pageBottom].
// 4. Time: full measure, full compute, and an incremental recompute after one block changes.
window.__sim = (opts = {}) => {
  const dom = document.querySelector(".ProseMirror");
  const pag = dom.querySelector("[data-rm-pagination]");
  const scale = parseFloat(dom.style.getPropertyValue("--text-editor-fit-scale")) > 0 ? parseFloat(dom.style.getPropertyValue("--text-editor-fit-scale")) : 1;
  const domTop = () => dom.getBoundingClientRect().top;
  const Q = (v) => opts.quantize ? Math.round(v * 64) / 64 : v;
  const Y = (y, top) => Q((y - top) / scale);

  // --- 1. reference breaks
  let top0 = domTop();
  const breakerRects = Array.from(pag.querySelectorAll(".breaker")).map((b) => b.getBoundingClientRect());
  const breakerBottoms = breakerRects.map((r) => r.bottom);
  const pageOfScreen = (y) => { let lo = 0, hi = breakerBottoms.length; while (lo < hi) { const m = (lo + hi) >> 1; if (breakerBottoms[m] <= y + 0.5) lo = m + 1; else hi = m; } return lo; };
  const blocks = Array.from(dom.children).filter((el) => !el.matches("[data-rm-pagination], .rm-first-page-header"));
  const ref = blocks.map((el) => { const r = el.getBoundingClientRect(); return [pageOfScreen(r.top), pageOfScreen(r.bottom - 1)]; });
  // Page bands in layout px from the editor top. The last breaker hides its gap and header,
  // so the period and band height come from the first two.
  const bands0 = breakerRects.map((r) => ({ top: Y(r.top, top0), bottom: Y(r.bottom, top0) }));
  const period = Q(bands0[1].top - bands0[0].top);
  const bandH = Q(bands0[0].bottom - bands0[0].top);
  const firstBandTop = bands0[0].top;
  const contentH = period - bandH;

  // --- 2. unpaginated measure
  pag.style.display = "none";
  const forcedEls = Array.from(dom.querySelectorAll(':scope > [data-type="page-break"]'));
  for (const el of forcedEls) { el.style.setProperty("--page-break-fill", "0px"); el.style.setProperty("--page-break-pull", "0px"); }
  const tMeasure0 = performance.now();
  top0 = domTop();
  const isAtomBox = (cs) =>
    /^(table|inline-table|flow-root|flex|inline-flex|grid|inline-grid|inline-block)$/.test(cs.display) ||
    (cs.overflowX !== "visible" && cs.overflowX !== "clip") || (cs.overflowY !== "visible" && cs.overflowY !== "clip");
  const inlineOnly = (el) => {
    for (const c of el.childNodes) {
      if (c.nodeType === 3) continue;
      if (c.nodeType !== 1) continue;
      const d = getComputedStyle(c).display;
      if (!d.startsWith("inline") && d !== "none" && d !== "contents") return false;
    }
    return true;
  };
  const range = document.createRange();
  const stats = { lines: 0, boxes: 0 };
  /** Atoms of `el`: [top, bottom, kind] in layout px; kind 1 = whole box, 0 = line box. */
  function atomsOf(el, out, top) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.position === "absolute" || cs.position === "fixed") return out;
    const r = el.getBoundingClientRect();
    if (isAtomBox(cs) || el.tagName === "IMG" || el.tagName === "HR") {
      if (r.height > 0) { out.push([Y(r.top, top), Y(r.bottom, top), 1]); stats.boxes++; }
      return out;
    }
    if (cs.display === "contents") { for (const c of el.children) atomsOf(c, out, top); return out; }
    if (inlineOnly(el)) {
      range.selectNodeContents(el);
      const rects = Array.from(range.getClientRects()).filter((x) => x.height > 0 && x.width >= 0).sort((a, b) => a.top - b.top);
      const lines = [];
      for (const x of rects) {
        const last = lines.at(-1);
        if (last && x.top < last[1] - 1) { last[0] = Math.min(last[0], x.top); last[1] = Math.max(last[1], x.bottom); }
        else lines.push([x.top, x.bottom]);
      }
      const ct = r.top + (parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop)) * scale;
      const cb = r.bottom - (parseFloat(cs.borderBottomWidth) + parseFloat(cs.paddingBottom)) * scale;
      if (lines.length === 0) { if (r.height > 0) { out.push([Y(r.top, top), Y(r.bottom, top), 1]); stats.boxes++; } return out; }
      for (let i = 0; i < lines.length; i++) {
        const a = i === 0 ? ct : (lines[i - 1][1] + lines[i][0]) / 2; // midpoint, quantized by Y
        const b = i === lines.length - 1 ? cb : (lines[i][1] + lines[i + 1][0]) / 2;
        out.push([Y(a, top), Y(b, top), 0]);
        stats.lines++;
      }
      return out;
    }
    for (const c of el.children) atomsOf(c, out, top);
    return out;
  }
  const model = blocks.map((el) => {
    const r = el.getBoundingClientRect();
    const forced = el.matches('[data-type="page-break"]');
    return { top: Y(r.top, top0), bottom: Y(r.bottom, top0), atoms: forced ? [] : atomsOf(el, [], top0), selfBox: false, forced };
  });
  for (const [i, el] of blocks.entries()) model[i].selfBox = model[i].atoms.length === 1 && model[i].atoms[0][2] === 1 && Math.abs(model[i].atoms[0][0] - model[i].top) < 0.5;
  const measureMs = performance.now() - tMeasure0;
  pag.style.display = "";

  // --- 3. compute breaks from data
  const bandIndexAt = (y) => Math.max(0, Math.floor((y - firstBandTop) / period));
  /** Moves [y0, y1) past any band it overlaps; returns the push. */
  const push = (y0, y1) => {
    if (y1 - y0 > contentH + 0.5) return 0; // taller than a page: placed as is (rows get stacked)
    let d = 0;
    for (;;) {
      const k = Math.max(0, Math.floor((y1 + d - firstBandTop) / period));
      let moved = false;
      for (const kk of [k - 1, k]) {
        if (kk < 0) continue;
        const bt = firstBandTop + kk * period, bb = bt + bandH;
        if (y0 + d < bb - 0.01 && y1 + d > bt + 0.01) { d = bb - y0; moved = true; break; }
      }
      if (!moved) return d;
    }
  };
  /** Breaks from block `from` on, with the offset carried in; stops early when `stopWhen` says so. */
  function compute(model, from = 0, offset = 0, out = [], stopWhen = null) {
    for (let i = from; i < model.length; i++) {
      const b = model[i];
      if (b.forced) {
        // text-editor-page-break-fill.ts: pulled up against the content before it; fills to the
        // next page end's bottom when content follows (its top when it is last); a break right
        // after a break belongs to the next page.
        const prevBottom = i > 0 ? out[i - 1].bottom : 0;
        const afterBreak = i > 0 && model[i - 1].forced;
        const from = afterBreak ? prevBottom + 0.5 : prevBottom - 0.5;
        const k = Math.max(0, Math.ceil((from - firstBandTop) / period));
        const endTop = firstBandTop + k * period, endBottom = endTop + bandH;
        const fillEnd = i < model.length - 1 ? endBottom : endTop;
        out[i] = { top: prevBottom, bottom: fillEnd, offset: fillEnd - b.bottom };
        offset = fillEnd - b.bottom;
        continue;
      }
      const before = offset;
      let firstTop = null;
      for (const [t, bt] of b.atoms) {
        offset += push(t + offset, bt + offset);
        if (firstTop == null) firstTop = t + offset;
      }
      const top = b.selfBox ? firstTop : b.top + before;
      out[i] = { top, bottom: b.bottom + offset, offset };
      if (stopWhen && stopWhen(i, offset)) return { out, stoppedAt: i };
    }
    return { out, stoppedAt: model.length };
  }
  const tC0 = performance.now();
  const full = compute(model).out;
  const computeMs = performance.now() - tC0;
  const pageOf = (y) => y < firstBandTop + bandH - 0.5 ? 0 : Math.floor((y + 0.5 - firstBandTop - bandH) / period) + 1;
  const sim = full.map((p) => [pageOf(p.top), pageOf(p.bottom - 1)]);
  const lastBottom = full.at(-1).bottom;
  const simPageCount = pageOf(lastBottom - 1) + 1;

  // --- 4. incremental: one block in the middle changes height by +1 line; recompute from it
  // and stop once the carried offset matches the old one (the breaks after it are unchanged).
  const mid = Math.floor(model.length / 2);
  const lineH = 24;
  const changed = model.map((b, i) => i < mid ? b : i === mid ? { ...b, bottom: b.bottom + lineH, atoms: [...b.atoms, [b.atoms.at(-1)?.[1] ?? b.bottom, (b.atoms.at(-1)?.[1] ?? b.bottom) + lineH, 0]] } : { ...b, top: b.top + lineH, bottom: b.bottom + lineH, atoms: b.atoms.map(([t, bt, k]) => [t + lineH, bt + lineH, k]) });
  const tI0 = performance.now();
  // A real cache stores per-block natural tops relative to the block, so later blocks need no
  // rewrite; here the shift is pre-applied, so the early stop compares offsets minus the shift.
  const inc = compute(changed, mid, mid > 0 ? full[mid - 1].offset : 0, [], (i, off) => i > mid && Math.abs((off + lineH) - full[i].offset) < 0.01 && false);
  const incFullMs = performance.now() - tI0;
  // Early stop: the page position of the content after the change re-aligns when the total
  // shift is a whole number of page periods modulo pushes; count how far it had to go.
  let realign = -1;
  for (let i = mid + 1; i < model.length; i++) {
    if (Math.abs((inc.out[i].top) - (full[i].top)) < 0.01 || (Math.abs(inc.out[i].top - full[i].top) % period) < 0.01) { realign = i; break; }
  }
  // Re-measuring the changed block: one block's atoms.
  pag.style.display = "none";
  const tR0 = performance.now();
  const one = atomsOf(blocks[mid], [], domTop());
  const remeasureOneMs = performance.now() - tR0;
  pag.style.display = "";

  // --- 5. screen from data: no floats; one spacer per push, inserted where the pushed atom
  // starts (block-level before a whole box, a block-level span at the line's first character
  // inside a paragraph). One write pass, then one read pass to check every block's pages.
  let render = null;
  if (opts.render) {
    const view = dom.editor.view;
    view.domObserver.stop();
    pag.style.display = "none";
    const top1 = domTop();
    // Find every insertion point first (reads), then insert (writes).
    const tFind0 = performance.now();
    const inserts = [];
    full.forEach((p, i) => {
      if (!p.pushes) return;
    });
    // Recompute pushes per block with atom indices (compute() above keeps only offsets).
    let offset = 0;
    model.forEach((b, i) => {
      b.atoms.forEach(([t, bt, kind], k) => {
        const d = push(t + offset, bt + offset);
        if (d > 0) inserts.push({ i, k, d, kind, natTop: t });
        offset += d;
      });
    });
    const walkerFor = (el) => document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const r1 = document.createRange();
    const points = inserts.map((ins) => {
      const el = blocks[ins.i];
      if (ins.kind === 1) {
        // The whole box: the deepest element whose top matches the atom's natural top.
        let box = el;
        for (const cand of el.querySelectorAll("*")) { const rr = cand.getBoundingClientRect(); if (Math.abs(Y(rr.top, top1) - ins.natTop) < 0.5 && rr.height > 0) { box = cand; break; } }
        return { box, ins };
      }
      // First text position whose line top reaches the atom's natural top.
      const lineTopScreen = top1 + ins.natTop * scale;
      const tw = walkerFor(el);
      for (let n = tw.nextNode(); n; n = tw.nextNode()) {
        let lo = 0, hi = n.data.length;
        r1.setStart(n, hi > 0 ? hi - 1 : 0); r1.setEnd(n, hi);
        const lastRect = r1.getClientRects()[0];
        if (!lastRect || lastRect.bottom < lineTopScreen + 1) continue;
        while (lo < hi) { const m = (lo + hi) >> 1; r1.setStart(n, m); r1.setEnd(n, m + 1); const rr = r1.getClientRects()[0]; if (rr && rr.bottom >= lineTopScreen + 1) hi = m; else lo = m + 1; }
        return { text: n, offset: lo, ins };
      }
      return { box: el, ins, fallback: true };
    });
    const findMs = performance.now() - tFind0;
    const tW0 = performance.now();
    blocks.forEach((el, i) => {
      if (!model[i].forced) return;
      const prevBottomNat = i > 0 ? model[i - 1].bottom : 0;
      el.style.setProperty("--page-break-pull", `${Math.max(0, model[i].top - prevBottomNat)}px`);
      el.style.setProperty("--page-break-fill", `${full[i].bottom - full[i].top}px`);
    });
    for (const pt of [...points].reverse()) {
      const sp = document.createElement(pt.box ? "div" : "span");
      sp.className = "spike-spacer";
      sp.style.cssText = `display:block;height:${pt.ins.d}px;margin:0;padding:0;border:0`;
      if (pt.box) pt.box.parentNode.insertBefore(sp, pt.box);
      else { const rest = pt.offset > 0 ? pt.text.splitText(pt.offset) : pt.text; rest.parentNode.insertBefore(sp, rest); }
    }
    const top2 = domTop();
    blocks.at(-1).getBoundingClientRect();
    const writeMs = performance.now() - tW0;
    const pagesOfRendered = blocks.map((el) => { const r = el.getBoundingClientRect(); const pa = (y) => { const yy = Y(y, top2); return yy < firstBandTop + bandH - 0.5 ? 0 : Math.floor((yy + 0.5 - firstBandTop - bandH) / period) + 1; }; return [pa(r.top), pa(r.bottom - 1)]; });
    const drift = blocks.map((el, i) => Y(el.getBoundingClientRect().top, top2) - full[i].top);
    const firstDrift = drift.findIndex((d) => Math.abs(d) > 0.05);
    const driftAt = (i) => i < 0 || i >= drift.length ? null : { i, d: +drift[i].toFixed(3), tag: blocks[i].tagName, simTop: +full[i].top.toFixed(2), page: sim[i] };
    const driftInfo = { first: driftAt(firstDrift), at4600: driftAt(4600), at4617: driftAt(4617), max: +Math.max(...drift.map(Math.abs)).toFixed(2), samples: [500, 1000, 2000, 3000, 4000, 4500, 4610].map((i) => i < drift.length ? +drift[i].toFixed(3) : null) };
    let rdiff = 0; const rFirst = [];
    for (let i = 0; i < ref.length; i++) if (ref[i][0] !== pagesOfRendered[i][0] || ref[i][1] !== pagesOfRendered[i][1]) { rdiff++; if (rFirst.length < 8) rFirst.push({ i, ref: ref[i], got: pagesOfRendered[i], tag: blocks[i].tagName, text: blocks[i].textContent.slice(0, 30) }); }
    render = { driftInfo, spacers: points.length, fallbacks: points.filter((p) => p.fallback).length, lineSpacers: points.filter((p) => p.text).length, findMs: Math.round(findMs), writeAndLayoutMs: Math.round(writeMs), diff: rdiff, firstDiffs: rFirst };
  }

  let diff = 0; const firstDiffs = [];
  for (let i = 0; i < ref.length; i++) if (ref[i][0] !== sim[i][0] || ref[i][1] !== sim[i][1]) { diff++; if (firstDiffs.length < 12) firstDiffs.push({ i, ref: ref[i], sim: sim[i], tag: blocks[i].tagName, cls: blocks[i].className.slice(0, 40), atoms: model[i].atoms.length, text: blocks[i].textContent.slice(0, 40) }); }
  return {
    blocks: blocks.length, refPageCount: breakerRects.length, simPageCount, diff, firstDiffs, stats, geometry: { period, bandH, firstBandTop, contentH, scale },
    render, measureMs: Math.round(measureMs), computeMs: +computeMs.toFixed(2), incFromMidMs: +incFullMs.toFixed(2), realignBlocksAfter: realign < 0 ? null : realign - mid, remeasureOneMs: +remeasureOneMs.toFixed(2), oneAtoms: one.length,
    ref, sim,
  };
};
