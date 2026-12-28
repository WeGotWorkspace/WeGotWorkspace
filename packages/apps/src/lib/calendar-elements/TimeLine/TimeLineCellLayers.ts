import { html, nothing, type TemplateResult } from "lit";
import type { TimelineBackdrop } from "../types/TimeLine.js";

/**
 * Backdrop slices for one cell, drawn first in `.cell-main` so events, markers and previews
 * paint over them. `toPct` maps a cell-local value to the axis percentage (window aware).
 */
export function backdropFragments(
  backdrops: readonly TimelineBackdrop[] | undefined,
  cell: number,
  span: number,
  toPct: (local: number) => number,
): TemplateResult[] | typeof nothing {
  if (!backdrops?.length) return nothing;
  const cellStart = cell * span;
  const frags: TemplateResult[] = [];
  for (const backdrop of backdrops) {
    const start = Math.max(backdrop.start, cellStart);
    const end = Math.min(backdrop.end, cellStart + span);
    if (!(end > start)) continue;
    const from = Math.max(0, toPct(start - cellStart));
    const to = Math.min(100, toPct(end - cellStart));
    if (!(to > from)) continue;
    frags.push(
      html`<div
        class="backdrop"
        part="backdrop"
        aria-hidden="true"
        style="--__backdrop-from:${from}%;--__backdrop-to:${to}%;--__backdrop-color:${backdrop.color}"
      ></div>`,
    );
  }
  return frags;
}

/** Marker lines for values inside this cell's absolute range; `todayCell` gets full emphasis. */
export function markerFragments(
  markers: readonly number[] | undefined,
  todayCell: number,
  cell: number,
  span: number,
  gridMax: number,
  toPct: (local: number) => number,
): TemplateResult[] | typeof nothing {
  if (!markers?.length) return nothing;
  const frags: TemplateResult[] = [];
  for (const m of markers) {
    if (!Number.isFinite(m) || m < 0 || m >= gridMax) continue;
    if (Math.floor(m / span) !== cell) continue;
    const pct = toPct(m - cell * span);
    if (pct < 0 || pct > 100) continue;
    const isToday = todayCell === cell;
    const emphasisClass = isToday ? " marker--anchor" : " marker--dimmed";
    frags.push(
      html`<div
        class="marker${emphasisClass}"
        part="marker${isToday ? "" : " marker-dimmed"}"
        style="--__marker-pos:${pct}%"
      ></div>`,
    );
  }
  return frags;
}
