// #2653: the matches drawn in the cells: only the text that matches, the current one stronger.
// The cells draw their text themselves (the active one from CSS), so the marks are a layer over
// the grid: for each visible cell with a match, the text is laid out in a hidden copy of the
// cell (same font, padding, width and wrapping) and the matching pieces are measured there.
// Only the cells in view are measured, once per frame at most.
import { useEffect, useRef } from "react";
import "./sheets-find-marks.css";
import { compileQuery, type FindMatch, type FindOptions } from "./find";

const CELL_ID = /-cell-(\d+)-(\d+)$/;
const COPIED = [
  "font",
  "lineHeight",
  "letterSpacing",
  "textAlign",
  "textTransform",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "boxSizing",
] as const;

/**
 * One mark: a box on the match with the cell's text again inside it, shifted so each letter
 * lands on the one beneath. `origin` is the cell's box, relative to the mark.
 */
function mark(
  box: { left: number; top: number; width: number; height: number },
  origin: { left: number; top: number; width: number; height: number },
  probe: HTMLElement,
  text: string,
  current: boolean,
) {
  const el = document.createElement("div");
  el.className = `sheets-find-mark${current ? " is-current" : ""}`;
  Object.assign(el.style, {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  const copy = document.createElement("div");
  copy.className = "sheets-find-mark__text";
  for (const name of COPIED) copy.style[name] = probe.style[name];
  Object.assign(copy.style, {
    left: `${origin.left}px`,
    top: `${origin.top}px`,
    width: `${origin.width}px`,
    height: `${origin.height}px`,
  });
  copy.textContent = text;
  el.append(copy);
  return el;
}

/** The pieces of one cell's shown text that match, as boxes relative to the cell. */
function rangesInCell(
  cell: HTMLElement,
  probe: HTMLElement,
  ranges: [number, number][],
): DOMRect[] {
  const style = getComputedStyle(cell);
  for (const name of COPIED) probe.style[name] = style[name];
  const box = cell.getBoundingClientRect();
  probe.style.width = `${box.width}px`;
  probe.style.height = `${box.height}px`;
  const text = probe.firstChild;
  if (!text) return [];
  const origin = probe.getBoundingClientRect();
  const out: DOMRect[] = [];
  for (const [start, end] of ranges) {
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    for (const r of range.getClientRects())
      out.push(new DOMRect(r.left - origin.left, r.top - origin.top, r.width, r.height));
  }
  return out;
}

export function SheetsFindMarks({
  matches,
  current,
  sheetId,
  query,
  options,
  version,
}: {
  /** The matches a person can see. */
  matches: readonly FindMatch[];
  current: FindMatch | undefined;
  sheetId: string;
  query: string;
  options: FindOptions;
  /** Changes with every edit: the text of a cell may have changed. */
  version: number;
}) {
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layerEl = layer.current;
    const host = layerEl?.parentElement;
    const compiled = compileQuery(query, options);
    if (!layer.current || !host || !("matcher" in compiled)) {
      layer.current?.replaceChildren();
      return;
    }
    const { matcher } = compiled;
    const here = new Map<string, FindMatch>();
    for (const m of matches) if (m.sheetId === sheetId) here.set(`${m.r}:${m.c}`, m);
    const probe = document.createElement("div");
    probe.setAttribute("aria-hidden", "true");
    Object.assign(probe.style, {
      position: "fixed",
      left: "-10000px",
      top: "0",
      visibility: "hidden",
      pointerEvents: "none",
      overflow: "hidden",
    });
    document.body.append(probe);
    let frame = 0;
    const draw = () => {
      frame = 0;
      const out = layer.current;
      const scroller = host.querySelector<HTMLElement>(".sx-scroller");
      if (!out) return;
      out.replaceChildren();
      if (!scroller || here.size === 0) return;
      // Marks stay under the column header and next to the row numbers, where the cells scroll.
      const view = scroller.getBoundingClientRect();
      const head = host.querySelector<HTMLElement>(".sx-colhead")?.getBoundingClientRect();
      const rows = host.querySelector<HTMLElement>(".sx-rowhead")?.getBoundingClientRect();
      const clip = {
        left: rows ? rows.right : view.left,
        top: head ? head.bottom : view.top,
        right: view.right,
        bottom: view.bottom,
      };
      const base = out.getBoundingClientRect();
      const frag = document.createDocumentFragment();
      for (const cell of scroller.querySelectorAll<HTMLElement>('[role="gridcell"][id]')) {
        const at = CELL_ID.exec(cell.id);
        const hit = at && here.get(`${at[1]}:${at[2]}`);
        if (!hit) continue;
        const box = cell.getBoundingClientRect();
        if (box.right < clip.left || box.left > clip.right) continue;
        if (box.bottom < clip.top || box.top > clip.bottom) continue;
        const text = cell.dataset.text ?? cell.textContent ?? "";
        probe.textContent = text;
        const found = matcher.ranges(text);
        // Found by its formula text only: the whole shown text carries the mark.
        const pieces = rangesInCell(cell, probe, found.length ? found : [[0, text.length]]);
        const isCurrent = current === hit;
        for (const piece of pieces) {
          const left = Math.max(box.left + piece.left, clip.left);
          const top = Math.max(box.top + piece.top, clip.top);
          const right = Math.min(box.left + piece.right, clip.right);
          const bottom = Math.min(box.top + piece.bottom, clip.bottom);
          if (right > left && bottom > top)
            frag.append(
              mark(
                {
                  left: left - base.left,
                  top: top - base.top,
                  width: right - left,
                  height: bottom - top,
                },
                { left: box.left - left, top: box.top - top, width: box.width, height: box.height },
                probe,
                text,
                isCurrent,
              ),
            );
        }
      }
      out.append(frag);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    draw();
    const scroller = host.querySelector<HTMLElement>(".sx-scroller");
    scroller?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    // Rows come and go as the grid scrolls, and a cell's text changes in place.
    const watch = new MutationObserver(schedule);
    if (scroller) watch.observe(scroller, { childList: true, subtree: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      watch.disconnect();
      probe.remove();
      layerEl?.replaceChildren();
    };
  }, [matches, current, sheetId, query, options, version]);
  return <div ref={layer} className="sheets-find-marks" aria-hidden="true" />;
}
