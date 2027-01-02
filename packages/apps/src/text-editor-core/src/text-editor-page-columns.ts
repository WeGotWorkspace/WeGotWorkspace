import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { textEditorScreenScale } from "@/text-editor-core/src/text-editor-fit-scale";
import {
  blockRange,
  changedBlocks,
  documentTables,
  type DocumentTable,
  tablesInBlocks,
} from "@/text-editor-core/src/text-editor-page-tables";

export { documentTables };

/**
 * With pages on, every table row is its own box (`text-editor.css`), so each row would
 * size its columns on its own: equal widths, unlike print, where the table sizes its
 * columns from all its content. This plugin lays out a hidden copy of each table as a
 * plain table at the width it has on the page, reads the column widths, and hands every cell
 * its width through `--text-editor-cell-width`. Decorations only: the document never
 * changes, and without pages the variable is unused.
 */

export const CELL_WIDTH_VAR = "--text-editor-cell-width";

const PAGINATION_CLASS = "rm-with-pagination";
/** Below this a width change is rounding noise, not a new layout. */
const WIDTH_EPSILON_PX = 0.25;

export type TableColumns = { pos: number; widths: readonly number[] };

type PageColumnsState = { columns: TableColumns[]; decorations: DecorationSet };

export const pageColumnsKey = new PluginKey<PageColumnsState>("textEditorPageColumns");

export type PageColumnsOptions = {
  isEnabled: () => boolean;
};

/** One decoration per cell: the sum of the columns it spans. */
export function cellWidthDecorations(
  doc: ProseMirrorNode,
  columns: readonly TableColumns[],
): Decoration[] {
  return columns.flatMap(({ pos, widths }) => {
    const table = doc.nodeAt(pos);
    if (table?.type.name !== "table") return [];
    const map = TableMap.get(table);
    if (map.width !== widths.length) return [];
    const seen = new Set<number>();
    const decorations: Decoration[] = [];
    for (const cellOffset of map.map) {
      if (seen.has(cellOffset)) continue;
      seen.add(cellOffset);
      const cell = table.nodeAt(cellOffset);
      if (!cell) continue;
      const { left, right } = map.findCell(cellOffset);
      const width = widths.slice(left, right).reduce((sum, value) => sum + value, 0);
      const from = pos + 1 + cellOffset;
      decorations.push(
        Decoration.node(from, from + cell.nodeSize, {
          style: `${CELL_WIDTH_VAR}: ${width.toFixed(2)}px`,
        }),
      );
    }
    return decorations;
  });
}

function sameColumns(a: readonly TableColumns[], b: readonly TableColumns[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, index) =>
        entry.pos === b[index]?.pos &&
        entry.widths.length === b[index].widths.length &&
        entry.widths.every(
          (width, col) => Math.abs(width - (b[index].widths[col] ?? 0)) < WIDTH_EPSILON_PX,
        ),
    )
  );
}

/**
 * Content width of `el`, unrounded: for the editor root, the text column inside the margins.
 * In layout px: `el` sits in the page column, which Fit to width scales on screen.
 */
function contentWidth(el: HTMLElement, scale: number): number {
  const style = getComputedStyle(el);
  return (
    el.getBoundingClientRect().width / scale -
    parseFloat(style.paddingLeft || "0") -
    parseFloat(style.paddingRight || "0") -
    parseFloat(style.borderLeftWidth || "0") -
    parseFloat(style.borderRightWidth || "0")
  );
}

/** Width the table may take: its block's container (the text column, a list item, a quote). */
function availableWidth(
  view: EditorView,
  table: HTMLTableElement,
  scale: number,
  byContainer: Map<HTMLElement, number>,
): number {
  const block = table.closest(".tableWrapper") ?? table;
  const parent = block.parentElement;
  const container = parent && parent !== view.dom ? parent : (view.dom as HTMLElement);
  let width = byContainer.get(container);
  if (width == null) {
    width = contentWidth(container, scale);
    byContainer.set(container, width);
  }
  return width;
}

function tableElement(view: EditorView, pos: number): HTMLTableElement | null {
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return null;
  return dom instanceof HTMLTableElement ? dom : dom.querySelector("table");
}

type ColumnsJob = { table: HTMLTableElement; node: ProseMirrorNode; width: number };

/**
 * Column widths of each table laid out as a plain table `width` px wide (as print does).
 * Each width is the box of a cell spanning only that column: a `<col>` has no layout box
 * in Firefox or Safari. A column with no such cell falls back to its `<col>`.
 *
 * All tables are laid out in one probe, added and read once: a probe per table made the
 * browser lay out the whole document again for every table (seconds on a long book).
 */
function measureColumns(view: EditorView, jobs: readonly ColumnsJob[]): number[][] {
  const host = view.dom.parentElement;
  if (!host || jobs.length === 0) return jobs.map(() => []);
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText =
    "position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;contain:layout style";
  const boxes = jobs.map(({ table, width }) => {
    const box = document.createElement("div");
    // The prose class brings the table, cell and text styles; no pagination class, so
    // the table is a table again.
    box.className = "text-editor-prose";
    box.style.width = `${width}px`;
    box.appendChild(table.cloneNode(true));
    probe.appendChild(box);
    return box;
  });
  host.appendChild(probe);
  try {
    return jobs.map(({ node }, job) => {
      const box = boxes[job]!;
      const map = TableMap.get(node);
      const cols = box.querySelectorAll(":scope > table > colgroup > col");
      const rows = box.querySelectorAll(":scope > table > tbody > tr");
      const widths: number[] = Array.from({ length: map.width }, () => 0);
      for (let row = 0; row < map.height; row += 1) {
        const cells = rows[row]?.children;
        if (!cells) continue;
        let index = 0;
        for (let col = 0; col < map.width; col += 1) {
          const rect = map.findCell(map.map[row * map.width + col]);
          if (rect.top !== row || rect.left !== col) continue;
          const cell = cells[index];
          index += 1;
          if (rect.right - rect.left === 1 && cell && widths[col] === 0) {
            widths[col] = cell.getBoundingClientRect().width;
          }
        }
      }
      return widths.map((value, col) => value || (cols[col]?.getBoundingClientRect().width ?? 0));
    });
  } finally {
    probe.remove();
  }
}

/** Tables measured at once when every table is measured: those nearest the cursor. */
const FIRST_TABLES = 6;
/** Tables measured per idle slice after that. */
const IDLE_TABLES = 8;

/** Bumped when late layout (images, fonts) may have changed column widths. */
let layoutGeneration = 0;

/** Last measurement per table node: unchanged tables at the same width are not measured again. */
const measured = new WeakMap<
  ProseMirrorNode,
  { width: number; widths: number[]; generation: number }
>();

/** What the columns were last measured against: a change means every table is measured again. */
function columnsConfigKey(view: EditorView, options: PageColumnsOptions): string {
  if (!options.isEnabled() || !view.dom.classList.contains(PAGINATION_CLASS)) return "off";
  // Inline page variables the page engine sets: no layout read.
  const style = view.dom.style;
  return ["--rm-page-width", "--rm-margin-left", "--rm-margin-right"]
    .map((name) => style.getPropertyValue(name))
    .join("|");
}

function currentColumns(
  view: EditorView,
  options: PageColumnsOptions,
  tables: readonly DocumentTable[],
): TableColumns[] {
  if (!options.isEnabled() || !view.dom.classList.contains(PAGINATION_CLASS)) return [];
  if (tables.length === 0) return [];
  // Reads first (one layout for every table), then one probe for the tables to measure.
  const scale = textEditorScreenScale(view.dom);
  const byContainer = new Map<HTMLElement, number>();
  const found = tables.flatMap(({ pos, node }) => {
    const table = tableElement(view, pos);
    if (!table) return [];
    const width = availableWidth(view, table, scale, byContainer);
    if (!(width > 0)) return [];
    return [{ pos, node, table, width }];
  });
  const toMeasure = found.filter(({ node, width }) => {
    const cached = measured.get(node);
    return !(
      cached &&
      cached.generation === layoutGeneration &&
      Math.abs(cached.width - width) < WIDTH_EPSILON_PX
    );
  });
  const results = new Map<ProseMirrorNode, number[]>();
  measureColumns(view, toMeasure).forEach((widths, index) => {
    results.set(toMeasure[index]!.node, widths);
  });
  return found.flatMap(({ pos, node, table, width }) => {
    const fresh = results.get(node);
    if (!fresh) return [{ pos, widths: measured.get(node)!.widths }];
    if (fresh.length !== TableMap.get(node).width || !fresh.every((w) => w > 0)) return [];
    const imagesPending = Array.from(table.querySelectorAll("img")).some((img) => !img.complete);
    if (!imagesPending) measured.set(node, { width, widths: fresh, generation: layoutGeneration });
    return [{ pos, widths: fresh }];
  });
}

function mapColumns(columns: readonly TableColumns[], tr: Transaction): TableColumns[] {
  return columns.flatMap((entry) => {
    const result = tr.mapping.mapResult(entry.pos, 1);
    return result.deleted ? [] : [{ pos: result.pos, widths: entry.widths }];
  });
}

export function createPageColumnsPlugin(options: PageColumnsOptions): Plugin<PageColumnsState> {
  return new Plugin<PageColumnsState>({
    key: pageColumnsKey,
    state: {
      init: () => ({ columns: [], decorations: DecorationSet.empty }),
      apply(tr, state) {
        const next = tr.getMeta(pageColumnsKey) as TableColumns[] | undefined;
        if (next) {
          return {
            columns: next,
            decorations: DecorationSet.create(tr.doc, cellWidthDecorations(tr.doc, next)),
          };
        }
        if (!tr.docChanged) return state;
        return {
          columns: mapColumns(state.columns, tr),
          decorations: state.decorations.map(tr.mapping, tr.doc),
        };
      },
    },
    props: {
      decorations: (state) => pageColumnsKey.getState(state)?.decorations,
    },
    view(view) {
      let frame: number | null = null;
      // Every table is measured on open, after an image or font loads, and when the page
      // changes; after an edit only the tables in the blocks it changed. With many tables,
      // those nearest the cursor are measured at once and the rest in idle time, a few at a
      // time (measuring a hundred tables held up opening a long Doc for most of a second).
      let checkAll = true;
      let checkedDoc = view.state.doc;
      let checkedKey = "";
      let checked = new WeakSet<ProseMirrorNode>();
      let idle: number | null = null;
      const withFresh = (tables: readonly DocumentTable[]): TableColumns[] => {
        tables.forEach(({ node }) => checked.add(node));
        const fresh = currentColumns(view, options, tables);
        const measuredAt = new Set(tables.map(({ pos }) => pos));
        const current = pageColumnsKey.getState(view.state)?.columns ?? [];
        const kept = current.filter((entry) => !measuredAt.has(entry.pos));
        return [...kept, ...fresh].sort((a, c) => a.pos - c.pos);
      };
      const idleStep = () => {
        idle = null;
        if (view.isDestroyed) return;
        const todo = documentTables(view.state.doc)
          .filter(({ node }) => !checked.has(node))
          .slice(0, IDLE_TABLES);
        if (todo.length === 0) return;
        const next = withFresh(todo);
        const current = pageColumnsKey.getState(view.state)?.columns ?? [];
        if (!sameColumns(next, current)) {
          view.dispatch(view.state.tr.setMeta(pageColumnsKey, next).setMeta("addToHistory", false));
        }
        scheduleIdle();
      };
      const scheduleIdle = () => {
        if (idle != null) return;
        idle =
          typeof requestIdleCallback === "function"
            ? requestIdleCallback(idleStep, { timeout: 1000 })
            : (setTimeout(idleStep, 50) as unknown as number);
      };
      const columnsToCheck = (): TableColumns[] | null => {
        const { doc } = view.state;
        const key = columnsConfigKey(view, options);
        if (checkAll || key !== checkedKey) {
          checkedKey = key;
          checked = new WeakSet();
          const tables = documentTables(doc);
          if (tables.length <= FIRST_TABLES) return withFresh(tables);
          const at = view.state.selection.from;
          const nearest = [...tables]
            .sort((a, c) => Math.abs(a.pos - at) - Math.abs(c.pos - at))
            .slice(0, FIRST_TABLES)
            .sort((a, c) => a.pos - c.pos);
          scheduleIdle();
          return withFresh(nearest);
        }
        const changed = changedBlocks(checkedDoc, doc);
        if (!changed) return null;
        const { start, end } = blockRange(doc, changed.from, changed.to);
        const current = pageColumnsKey.getState(view.state)?.columns ?? [];
        const kept = current.filter((entry) => entry.pos < start || entry.pos >= end);
        const tables = tablesInBlocks(doc, changed.from, changed.to);
        return [...kept, ...currentColumns(view, options, tables)].sort((a, c) => a.pos - c.pos);
      };
      const sync = () => {
        frame = null;
        if (view.isDestroyed) return;
        const next = columnsToCheck();
        checkAll = false;
        checkedDoc = view.state.doc;
        const current = pageColumnsKey.getState(view.state)?.columns ?? [];
        if (!next || sameColumns(next, current)) return;
        view.dispatch(view.state.tr.setMeta(pageColumnsKey, next).setMeta("addToHistory", false));
      };
      const schedule = () => {
        if (frame != null || typeof requestAnimationFrame !== "function") return;
        frame = requestAnimationFrame(sync);
      };
      const relayout = () => {
        layoutGeneration += 1;
        checkAll = true;
        schedule();
      };
      view.dom.addEventListener("load", relayout, true);
      void document.fonts?.ready.then(relayout);
      schedule();
      return {
        // Measuring waits for the next frame, so a burst of typing measures once.
        update(_view, previous) {
          if (previous.doc !== view.state.doc || columnsConfigKey(view, options) !== checkedKey) {
            schedule();
          }
        },
        destroy() {
          if (idle != null) {
            if (typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
            else clearTimeout(idle);
          }
          view.dom.removeEventListener("load", relayout, true);
          if (frame != null) cancelAnimationFrame(frame);
        },
      };
    },
  });
}
