/** The page engine's public read types (kept apart so the engine file stays under its size). */
import type { PageBlock, PageBreak } from "@/text-editor-core/src/text-editor-page-flow";

/** What one measuring pass cost, for the bench harness. */
export type PageEngineStats = {
  /**
   * The browser's layout after the edit, forced by the first read. It would run before the
   * next paint anyway; counted apart from the engine's own work.
   */
  layoutMs?: number;
  measureMs: number;
  reflowMs: number;
  measured: number;
  visited: number;
};

/** Read-only view of the engine's current breaks. */
export type PageEngineSnapshot = {
  pageCount: number;
  breaks: () => PageBreak[];
  pagesOf: (block: number) => [number, number];
  /** Top and bottom of a block on the pages, in layout px from the first page's content top. */
  placementOf: (block: number) => { top: number; bottom: number };
  /** The measured block (atoms, height, gap), for tests and the bench. */
  blockOf: (block: number) => PageBlock;
  blockCount: number;
  last: PageEngineStats | null;
};

/** Running totals of the engine's work, for the bench: per key = difference / keys. */
export type PageEngineTotals = {
  layoutMs: number;
  /** Times a redraw found the view between states and waited for it. */
  drawWaits: number;
  measureMs: number;
  reflowMs: number;
  renderMs: number;
  passes: number;
};
