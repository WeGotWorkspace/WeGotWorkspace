import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { textEditorScreenScale } from "@/text-editor-core/src/text-editor-fit-scale";
import { pageColumnsKey } from "./text-editor-page-columns";
import {
  blockRange,
  changedBlocks,
  documentTables,
  type DocumentTable,
  tablesInBlocks,
} from "./text-editor-page-tables";

/**
 * With pages on, every table row is its own box, so a row moves to the next page whole.
 * A row taller than one page fits on no page and would push pages out forever. Such a
 * row gets `text-editor-row--stacked`: its cells stack as plain blocks whose lines flow
 * across page ends. A decoration, so ProseMirror owns the class and the document is
 * never touched.
 */

export const STACKED_ROW_CLASS = "text-editor-row--stacked";

export const pageRowsKey = new PluginKey<DecorationSet>("textEditorPageRows");
const PAGINATION_CLASS = "rm-with-pagination";

export type PageRowsOptions = {
  isEnabled: () => boolean;
  /** Height of one page's content area in CSS px. */
  contentHeight: () => number;
};

/**
 * Positions of the rows of every table the page view lays out, including tables in a list
 * or quote: the same tables that get column widths. A table inside a cell is skipped.
 */
export function tableRowPositions(doc: ProseMirrorNode): number[] {
  const positions: number[] = [];
  for (const { pos, node } of documentTables(doc)) {
    node.forEach((_row, rowOffset) => positions.push(pos + 1 + rowOffset));
  }
  return positions;
}

/** What the rows were last checked against: a change means every row is checked again. */
function rowsConfigKey(view: EditorView, options: PageRowsOptions): string {
  const on = options.isEnabled() && view.dom.classList.contains(PAGINATION_CLASS);
  return on ? String(options.contentHeight()) : "off";
}

/**
 * Rows of `tables` taller than a page. A stacked row is never shorter than the same row as
 * a table row, so a row stays stacked until its stacked height fits: no flip-flopping.
 */
function oversizeRows(
  view: EditorView,
  options: PageRowsOptions,
  tables: readonly DocumentTable[],
): number[] {
  if (!options.isEnabled() || !view.dom.classList.contains(PAGINATION_CLASS)) return [];
  const limit = options.contentHeight();
  if (!(limit > 0)) return [];
  // Fit to width scales the page column on screen; the limit is in layout px.
  const scale = textEditorScreenScale(view.dom);
  const rows: number[] = [];
  for (const { pos, node } of tables) {
    const elements = rowElements(view, pos, node);
    node.forEach((_row, rowOffset, index) => {
      const rowPos = pos + 1 + rowOffset;
      const dom = elements ? elements[index] : view.nodeDOM(rowPos);
      if (dom instanceof HTMLElement && dom.getBoundingClientRect().height / scale > limit) {
        rows.push(rowPos);
      }
    });
  }
  return rows;
}

/**
 * The `<tr>`s of the table at `pos`, in document order: one lookup per table instead of
 * one per row, which in a long document walks from the root each time. Null when they do
 * not line up one to one with the table's rows; the caller then looks each row up.
 */
function rowElements(view: EditorView, pos: number, node: ProseMirrorNode): Element[] | null {
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return null;
  const table = dom instanceof HTMLTableElement ? dom : dom.querySelector("table");
  if (!table) return null;
  const elements = Array.from(table.querySelectorAll(":scope > tbody > tr"));
  return elements.length === node.childCount ? elements : null;
}

function stackedRows(view: EditorView): number[] {
  return (pageRowsKey.getState(view.state)?.find() ?? []).map((deco) => deco.from);
}

function sameRows(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((pos, index) => pos === b[index]);
}

function rowDecorations(doc: ProseMirrorNode, positions: readonly number[]): DecorationSet {
  const decorations = positions.flatMap((pos) => {
    const row = doc.nodeAt(pos);
    if (row?.type.name !== "tableRow") return [];
    return [Decoration.node(pos, pos + row.nodeSize, { class: STACKED_ROW_CLASS })];
  });
  return DecorationSet.create(doc, decorations);
}

export function createPageRowsPlugin(options: PageRowsOptions): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: pageRowsKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const next = tr.getMeta(pageRowsKey) as number[] | undefined;
        if (next) return rowDecorations(tr.doc, next);
        return set.map(tr.mapping, tr.doc);
      },
    },
    props: {
      decorations: (state) => pageRowsKey.getState(state),
    },
    view(view) {
      let frame: number | null = null;
      // Every row is checked on open, after an image or font loads, and when the page size
      // changes; after an edit only the rows of tables in the blocks it changed.
      let checkAll = true;
      let checkedDoc = view.state.doc;
      let checkedKey = "";
      const rowsToCheck = (): { next: number[] } | null => {
        const { doc } = view.state;
        const key = rowsConfigKey(view, options);
        if (checkAll || key !== checkedKey) {
          checkedKey = key;
          return { next: oversizeRows(view, options, documentTables(doc)) };
        }
        const changed = changedBlocks(checkedDoc, doc);
        if (!changed) return null;
        const { start, end } = blockRange(doc, changed.from, changed.to);
        const kept = stackedRows(view).filter((pos) => pos < start || pos >= end);
        const tables = tablesInBlocks(doc, changed.from, changed.to);
        return { next: [...kept, ...oversizeRows(view, options, tables)].sort((a, c) => a - c) };
      };
      const sync = () => {
        frame = null;
        if (view.isDestroyed) return;
        const result = rowsToCheck();
        checkAll = false;
        checkedDoc = view.state.doc;
        if (!result || sameRows(result.next, stackedRows(view))) return;
        view.dispatch(
          view.state.tr.setMeta(pageRowsKey, result.next).setMeta("addToHistory", false),
        );
      };
      const schedule = () => {
        if (frame != null || typeof requestAnimationFrame !== "function") return;
        frame = requestAnimationFrame(sync);
      };
      const relayout = () => {
        checkAll = true;
        schedule();
      };
      view.dom.addEventListener("load", relayout, true);
      void document.fonts?.ready.then(relayout);
      schedule();
      return {
        // Row heights are read in the next frame, not on every keystroke.
        update(_view, previous) {
          // New column widths (a transaction of their own, no document change) change the
          // height of the rows of those tables.
          if (
            previous.doc === view.state.doc &&
            pageColumnsKey.getState(previous) !== pageColumnsKey.getState(view.state)
          ) {
            relayout();
            return;
          }
          if (previous.doc !== view.state.doc || rowsConfigKey(view, options) !== checkedKey) {
            schedule();
          }
        },
        destroy() {
          view.dom.removeEventListener("load", relayout, true);
          if (frame != null) cancelAnimationFrame(frame);
        },
      };
    },
  });
}

/**
 * The tables `page-columns` or `page-rows` laid out again, by position: those whose column
 * widths changed (columns are measured a few tables at a time after open), every table when
 * the rows changed, none when neither did.
 */
export function tablesLaidOut(previous: EditorState, next: EditorState): number[] | "all" {
  if (pageRowsKey.getState(previous) !== pageRowsKey.getState(next)) return "all";
  const before = pageColumnsKey.getState(previous);
  const after = pageColumnsKey.getState(next);
  if (before === after) return [];
  const old = new Map((before?.columns ?? []).map((entry) => [entry.pos, entry.widths]));
  const positions = new Set<number>();
  for (const { pos, widths } of after?.columns ?? []) {
    const was = old.get(pos);
    old.delete(pos);
    if (!was || was.length !== widths.length || was.some((w, i) => w !== widths[i])) {
      positions.add(pos);
    }
  }
  // Tables that lost their widths.
  for (const pos of old.keys()) positions.add(pos);
  return [...positions];
}
