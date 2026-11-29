import { WidthDialog } from "./a11y-parts";
import { GridScrollbars } from "./grid-scrollbars";
import { ContextMenu } from "./context-menu";
import { LOCAL, setColumnWidth } from "./grid-ops";
import "./sheet-grid.css";
import { DEFAULT_W, gridProps } from "./sheet-grid-util";
import type { SheetGridProps } from "./sheet-grid-types";
import { createMenu, createRowColOps } from "./grid-commands";
import { createKeyHandlers, dockLayout } from "./grid-keys";
import { computeEditorLayout, computeLayout } from "./grid-layout";
import { createPointerHandlers, useDragRefs } from "./grid-pointer";
import { createBarParts, createRenderers } from "./grid-render-parts";
import { renderFormulaBar } from "./grid-formula-bar";
import { renderEditorLayer, renderScroller } from "./grid-scroller";
import { useClipboardCopy, useClipboardPaste } from "./use-grid-clipboard";
import { useRemoteDigest, useUndoAndPresence } from "./use-grid-collab";
import { useFormulaAssist, useGridEditor } from "./use-grid-editor";
import {
  useGridFocusEffects,
  useGridStatus,
  usePinchZoom,
  useSelectionSpeech,
} from "./use-grid-effects";
import { useGridFrame, useGridState } from "./use-grid-frame";
import { useGridGeometry, useGridLookups } from "./use-grid-geometry";
import { useAutoFit, useFillOps } from "./use-grid-mutations";

/**
 * The sheet grid. One context object per render collects state, geometry and handlers in
 * stages; the hooks run in a fixed order (their effects run in that order too), then the
 * handler factories and render helpers read from the finished context.
 */
export function SheetGrid(props: SheetGridProps) {
  const g0 = gridProps(props);
  const g1 = Object.assign(g0, useGridFrame(g0));
  const g2 = Object.assign(g1, useGridState(g1));
  const g3 = Object.assign(g2, useGridGeometry(g2));
  const g4 = Object.assign(g3, useGridLookups(g3));
  const g5 = Object.assign(g4, useUndoAndPresence(g4));
  const g6 = Object.assign(g5, useRemoteDigest(g5));
  const g7 = Object.assign(g6, useGridEditor(g6));
  const g8 = Object.assign(g7, useFormulaAssist(g7));
  const g9 = Object.assign(g8, useFillOps(g8));
  const g10 = Object.assign(g9, useClipboardCopy(g9));
  const g11 = Object.assign(g10, useClipboardPaste(g10));
  const g12 = Object.assign(g11, useAutoFit(g11));
  const g13 = Object.assign(g12, createRowColOps(g12));
  const g14 = Object.assign(g13, createMenu(g13), dockLayout(g13), useDragRefs());
  const g15 = Object.assign(g14, createKeyHandlers(g14));
  const g16 = Object.assign(g15, createPointerHandlers(g15));
  useGridFocusEffects(g16);
  const g17 = Object.assign(g16, usePinchZoom(g16));
  const g18 = Object.assign(g17, computeLayout(g17));
  const g19 = Object.assign(g18, computeEditorLayout(g18));
  const g20 = Object.assign(g19, useGridStatus(g19));
  const g21 = Object.assign(g20, useSelectionSpeech(g20));
  const g = Object.assign(g21, createRenderers(g21), createBarParts(g21));
  const {
    HEAD,
    activeDetails,
    bodyH,
    coarse,
    columns,
    doc,
    edit,
    focusGrid,
    frozenH,
    frozenW,
    gridId,
    gridOwnsFocus,
    headerName,
    height,
    inputRef,
    live,
    menu,
    menuItems,
    rootRef,
    rowH,
    rowHeadW,
    say,
    scrollerRef,
    setMenu,
    setWidthDialog,
    sheet,
    showStatus,
    status,
    toast,
    totalW,
    touchVariant,
    widthDialog,
    widths,
    zoom,
  } = g;

  return (
    <div
      ref={rootRef}
      className="sx-root"
      style={{ height }}
      onFocusCapture={(e) => {
        const t = e.target as HTMLElement;
        gridOwnsFocus.current = t === inputRef.current || !!t.closest?.('[role="grid"]');
      }}
      onBlurCapture={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && !rootRef.current?.contains(next)) gridOwnsFocus.current = false;
      }}
    >
      {/* The bar keeps its place in the layout; on a phone it docks above the keyboard while editing. */}
      {renderFormulaBar(g)}
      <div
        className="sx-viewport"
        data-touch-variant={touchVariant}
        data-coarse={coarse ? "true" : undefined}
        style={{ ["--sx-row-h" as string]: `${rowH}px`, ["--sx-zoom" as string]: String(zoom) }}
      >
        {renderScroller(g)}

        {renderEditorLayer(g)}
        {toast ? (
          <div className="sx-toast" role="status">
            {toast}
          </div>
        ) : null}
        <GridScrollbars
          scrollerRef={scrollerRef}
          top={HEAD + frozenH}
          start={rowHeadW + frozenW}
          contentKey={`${totalW}x${bodyH}`}
        />
      </div>
      <div className="sx-status" data-testid="status" hidden={!showStatus}>
        {status.count > 1 ? (
          <>
            {status.nums > 0 ? <span>Sum {Number(status.sum.toFixed(10))}</span> : null}
            {status.nums > 0 ? (
              <span>Average {Number((status.sum / status.nums).toFixed(10))}</span>
            ) : null}
            <span>Count {status.count}</span>
          </>
        ) : null}
        {edit ? (
          <span data-testid="edit-mode">{edit.mode === "enter" ? "Enter" : "Edit"}</span>
        ) : null}
      </div>
      {/* Two polite regions, alternated, so a repeated message is spoken again. */}
      <div className="sx-sr" aria-live="polite" data-testid="live-a">
        {live.n % 2 === 1 ? live.text : ""}
      </div>
      <div className="sx-sr" aria-live="polite" data-testid="live-b">
        {live.n % 2 === 0 && live.n > 0 ? live.text : ""}
      </div>
      <div id={`${gridId}-desc`} hidden>
        {activeDetails}
      </div>
      <div id={`${gridId}-help`} hidden>
        Arrow keys move. Enter or F2 edits, Escape cancels. Tab moves to the next cell. F6 leaves
        the sheet. Shift+F10 opens the cell menu.
      </div>
      {widthDialog ? (
        <WidthDialog
          title={
            widthDialog.cols.length === 1
              ? `Width of column ${headerName(widthDialog.cols[0]!)}`
              : `Width of ${widthDialog.cols.length} columns`
          }
          initial={Math.round(widths[widthDialog.cols[0] ?? 0] ?? DEFAULT_W)}
          onCancel={() => {
            setWidthDialog(null);
            focusGrid();
          }}
          onSave={(w) => {
            doc.transact(() => {
              for (const c of widthDialog.cols) {
                const col = columns[c];
                if (col) setColumnWidth(sheet, col.colId, w);
              }
            }, LOCAL);
            setWidthDialog(null);
            say(`Width set to ${w} pixels`);
            focusGrid();
          }}
        />
      ) : null}
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={
            menu.kind === "row"
              ? "Row actions"
              : menu.kind === "col"
                ? "Column actions"
                : "Cell actions"
          }
          items={menuItems(menu.kind)}
          onClose={(refocus) => {
            setMenu(null);
            if (!refocus) return;
            focusGrid();
            // While the menu is open its focus trap pulls focus back in; once it is gone the
            // item that had focus leaves with it and focus lands on <body>. Take it back then,
            // unless something the item opened (the width dialog) has it.
            setTimeout(() => {
              const now = document.activeElement;
              if (!now || now === document.body) focusGrid();
            }, 0);
          }}
        />
      ) : null}
    </div>
  );
}
