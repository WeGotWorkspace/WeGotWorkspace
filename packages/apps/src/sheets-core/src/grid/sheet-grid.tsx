import { Plus } from "lucide-react";
import { WidthDialog } from "./a11y-parts";
import { GridScrollbars } from "./grid-scrollbars";
import { ContextMenu } from "./context-menu";
import { hereText } from "./formula-assist";
import { LOCAL, setColumnWidth } from "./grid-ops";
import { lastRange } from "./selection";
import { cellPlace } from "./a11y";
import { DEFAULT_W, fileRef } from "./grid-shared";
import { AddTip } from "./grid-row";
import { RangeValidationHost } from "./range-validation-host";
import {
  focusHeader,
  hiddenColumnRuns,
  openMenuEntries,
  ShowHiddenChip,
  showColumnsLabel,
  useHiddenMenu,
} from "./grid-hidden";
import { columnLetters, setColumnsHidden } from "../model/ops";
import type { Props } from "./grid-shared";
import { renderFormulaBar } from "./grid-formula-bar";
import { useGridCore } from "./use-grid-core";
import { useGridEditing } from "./use-grid-editing";
import { useGridEdits } from "./use-grid-edits";
import { useGridMenu } from "./use-grid-menu";
import { useGridKeyboard } from "./use-grid-keyboard";
import { useGridPointer } from "./use-grid-pointer";
import { useGridRowResize } from "./use-grid-row-resize";
import { useGridViewport } from "./use-grid-viewport";
import { useGridLayout } from "./use-grid-layout";
import "./sheet-grid.css";

export type { SelectionStatus } from "./grid-shared";

/** The spreadsheet grid. Each hook takes what the ones before it give (see their files). */
export function SheetGrid(props: Props) {
  const hiddenMenu = useHiddenMenu();
  const partCore = useGridCore(props);
  const partEditing = useGridEditing({ ...partCore });
  const partEdits = useGridEdits({ ...partCore, ...partEditing });
  const partMenu = useGridMenu({ ...partCore, ...partEditing, ...partEdits });
  const partKeyboard = useGridKeyboard({ ...partCore, ...partEditing, ...partEdits, ...partMenu });
  const partPointer = useGridPointer({
    ...partCore,
    ...partEditing,
    ...partEdits,
    ...partMenu,
    ...partKeyboard,
  });
  const rowResize = useGridRowResize(partCore);
  const partViewport = useGridViewport({
    ...partCore,
    ...partEditing,
    ...partEdits,
    ...partMenu,
    ...partKeyboard,
    ...partPointer,
  });
  const partLayout = useGridLayout({
    ...partCore,
    ...partEditing,
    ...partEdits,
    ...partMenu,
    ...partKeyboard,
    ...partPointer,
    ...partViewport,
  });
  const g = {
    ...partCore,
    ...partEditing,
    ...partEdits,
    ...partMenu,
    ...partKeyboard,
    ...partPointer,
    ...partViewport,
    ...partLayout,
  };
  const {
    HEAD,
    HEADER_H,
    act,
    acId,
    acIndex,
    acPicked,
    acPlacement,
    acStyle,
    acceptSuggestion,
    active,
    activeDetails,
    activeRendered,
    barRef,
    bodyH,
    bodyRowIdx,
    calloutLeft,
    calloutTop,
    cellFocus,
    coarse,
    colCount,
    colHead,
    columnHint,
    columns,
    defs,
    commit,
    copyFromMenu,
    doc,
    docked,
    drag,
    drop,
    edit,
    editRef,
    first,
    focusGrid,
    frozen,
    frozenCols,
    frozenH,
    frozenOverlay,
    frozenW,
    geo,
    gridId,
    gridOwnsFocus,
    hRange,
    hWholeCols,
    hWholeRows,
    handle,
    handlesFor,
    headerName,
    height,
    inputBox,
    inputRef,
    insertColsAt,
    insertRowsAt,
    isFormula,
    last,
    lefts,
    live,
    menu,
    menuItems,
    mirrorSpans,
    onAtClick,
    onContextMenu,
    onCopyOrCut,
    onDoubleClick,
    onInputChange,
    onInputKeyDown,
    onPaste,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    openMenuAt,
    optionLabel,
    overlayFor,
    pasteFromMenu,
    readOnly,
    renderRow,
    resizer,
    revealEnd,
    rootRef,
    rowCount,
    rowH,
    rowHeadW,
    say,
    scroll,
    scrollerRef,
    segs,
    selRef,
    setCallout,
    setDrop,
    setEdit,
    setFillFor,
    setFillPreview,
    setMenu,
    setValidationDialog,
    setWidthDialog,
    sheet,
    showCallout,
    showHandles,
    showStatus,
    sigHelp,
    status,
    stopGrid,
    suggestions,
    suppressCompat,
    toast,
    topInset,
    totalW,
    touchVariant,
    view,
    validationDialog,
    visCols,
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
      {renderFormulaBar(g, props.nameBoxSheets)}
      <div
        className="sx-viewport"
        data-touch-variant={touchVariant}
        data-coarse={coarse ? "true" : undefined}
        style={{ ["--sx-row-h" as string]: `${rowH}px`, ["--sx-zoom" as string]: String(zoom) }}
      >
        <div
          ref={scrollerRef}
          className="sx-scroller"
          role="grid"
          aria-label={view.name ? `${view.name} sheet` : "Sheet"}
          aria-rowcount={rowCount + 1}
          aria-colcount={colCount + 1}
          aria-multiselectable="true"
          aria-describedby={`${gridId}-help`}
          data-testid="grid"
          style={{
            inset: 0,
          }}
          onPointerDown={(e) => rowResize.onRowResizeDown(e) || onPointerDown(e)}
          onPointerMove={(e) => rowResize.onRowResizeMove(e) || onPointerMove(e)}
          onPointerUp={(e) => rowResize.onRowResizeUp(e) || onPointerUp(e)}
          onPointerCancel={() => {
            rowResize.onRowResizeCancel();
            const d = drag.current;
            if (d?.kind === "touch") window.clearTimeout(d.timer);
            drag.current = null;
            setFillPreview(null);
            setDrop(null);
          }}
          onMouseDown={(e) => e.preventDefault()}
          onTouchEnd={(e) => {
            if (!suppressCompat.current) return;
            suppressCompat.current = false;
            e.preventDefault();
          }}
          onDoubleClick={(e) => rowResize.onRowResizeDoubleClick() || onDoubleClick(e)}
          onContextMenu={onContextMenu}
          onClick={onAtClick}
        >
          <div
            role="rowgroup"
            className="sx-layer sx-layer--sticky"
            data-frozen={frozen > 0 ? "true" : undefined}
            style={{
              position: "sticky",
              top: 0,
              zIndex: 3,
              width: totalW + rowHeadW,
              height: HEAD + frozenH,
            }}
          >
            {topInset > 0 ? (
              <div
                className="sx-topband"
                aria-hidden="true"
                style={{ height: topInset, width: Math.max(totalW + rowHeadW, scroll.w) }}
              />
            ) : null}
            <div
              role="row"
              aria-rowindex={1}
              className="sx-row"
              style={{
                top: topInset,
                height: HEADER_H,
                width: totalW + rowHeadW,
                background: "var(--sx-head-bg)",
                borderBottom: "1px solid var(--sx-line-strong)",
                boxSizing: "border-box",
              }}
            >
              <div
                className="sx-corner"
                data-testid="corner"
                role="columnheader"
                aria-colindex={1}
                style={{
                  position: "sticky",
                  left: 0,
                  width: rowHeadW,
                  height: HEADER_H,
                  zIndex: 4,
                }}
              >
                <span className="sx-sr">Row</span>
              </div>
              {frozenCols > 0 ? (
                <div
                  role="presentation"
                  className="sx-frozen-cols sx-frozen-cols--head"
                  style={{ left: rowHeadW, width: frozenW, height: HEADER_H }}
                >
                  {visCols.filter((c) => c < frozenCols).map((c) => colHead(c, lefts[c] ?? 0))}
                  {visCols.filter((c) => c < frozenCols).map((c) => resizer(c, lefts[c + 1] ?? 0))}
                </div>
              ) : null}
              {visCols
                .filter((c) => c >= frozenCols)
                .map((c) => colHead(c, rowHeadW + (lefts[c] ?? 0)))}
              {visCols
                .filter((c) => c >= frozenCols)
                .map((c) => resizer(c, rowHeadW + (lefts[c + 1] ?? 0)))}
              {hiddenColumnRuns(columns).map((run, runIndex) => {
                const edge =
                  run.at === 0 ? "start" : run.at + run.ids.length >= colCount ? "end" : undefined;
                const label = showColumnsLabel(run.names);
                const x = rowHeadW + (lefts[run.at] ?? 0);
                const listed = openMenuEntries(
                  columns.map((col, c) => ({ id: col.colId, hidden: !!col.hidden, c, col })),
                  hiddenMenu.openIds,
                  run.ids,
                ).map((x) => ({
                  id: x.id,
                  c: x.c,
                  label: x.col.name || x.col.ref || columnLetters(x.c + 1),
                }));
                // The chip whose run holds the first listed column carries the open menu.
                const firstOpened = columns.find(
                  (col) => col.hidden && hiddenMenu.openIds?.includes(col.colId),
                )?.colId;
                const owner = !!firstOpened && run.ids.includes(firstOpened);
                const entries = owner
                  ? listed
                  : run.ids.map((id, i) => ({
                      id,
                      c: run.at + i,
                      label: run.names[i] || columnLetters(run.at + i + 1),
                    }));
                return (
                  <ShowHiddenChip
                    // By place, not by first column: showing the first one of a run must not remount
                    // the chip, or its open menu closes.
                    key={`show-${runIndex}`}
                    axis="col"
                    count={run.ids.length}
                    edge={edge}
                    label={label}
                    testId="show-hidden-cols"
                    style={{
                      left: x,
                      top: (HEADER_H - 22) / 2,
                    }}
                    readOnly={readOnly}
                    menuOpen={owner}
                    onMenuOpenChange={(open) => hiddenMenu.setOpenIds(open ? run.ids : null)}
                    menu={{ heading: "Hidden columns", entries }}
                    onShow={(ids) => {
                      const shown = ids ?? entries.map((e) => e.id);
                      setColumnsHidden(sheet, shown, false);
                      const first = entries.find((e) => e.id === shown[0]);
                      act(
                        shown.length === 1
                          ? `${first?.label ?? "Column"} shown`
                          : `${shown.length} columns shown`,
                      );
                      if (!ids) return;
                      const left = entries.filter((e) => !shown.includes(e.id));
                      if (left.length === 0) {
                        hiddenMenu.setOpenIds(null);
                        if (first) focusHeader(`[data-testid="colhead-${first.c}"]`);
                      } else hiddenMenu.setOpenIds(left.map((e) => e.id));
                    }}
                  />
                );
              })}
              {showHandles && hWholeCols
                ? handle(false, "col", {
                    left: rowHeadW + (lefts[hRange.c1] ?? 0),
                    top: HEADER_H / 2,
                  })
                : null}
              {showHandles && hWholeCols
                ? handle(true, "col", {
                    left: rowHeadW + (lefts[hRange.c2 + 1] ?? 0),
                    top: HEADER_H / 2,
                  })
                : null}
              {readOnly ? null : (
                <AddTip label="Add column">
                  <button
                    type="button"
                    className="sx-add sx-add--col"
                    data-testid="add-column"
                    aria-label="Add column"
                    style={{ left: rowHeadW + totalW, height: HEADER_H }}
                    onPointerDown={stopGrid}
                    onClick={(e) => {
                      e.stopPropagation();
                      insertColsAt(colCount, 1);
                    }}
                  >
                    <Plus aria-hidden="true" />
                  </button>
                </AddTip>
              )}
              {drop?.axis === "col" ? (
                <div
                  className="sx-o sx-o-drop"
                  data-testid="drop-indicator"
                  style={{
                    left: rowHeadW + (lefts[drop.index] ?? totalW) - 1,
                    top: 0,
                    width: 3,
                    height: HEADER_H,
                  }}
                />
              ) : null}
            </div>
            {Array.from({ length: frozen }, (_, r) => renderRow(r, HEAD + geo.top(r)))}
            {frozen > 0 ? (
              <div
                className="sx-overlay"
                aria-hidden="true"
                style={{ top: HEAD, height: frozenH, zIndex: 1 }}
              >
                {overlayFor(0, frozen - 1, (r) => geo.top(r))}
              </div>
            ) : null}
            {frozen > 0 ? frozenOverlay(0, frozen - 1, (r) => geo.top(r), HEAD, frozenH) : null}
            {frozen > 0 && showHandles ? (
              <div className="sx-overlay" style={{ top: HEAD, height: frozenH, zIndex: 2 }}>
                {handlesFor(0, frozen - 1, (r) => geo.top(r))}
              </div>
            ) : null}
          </div>
          <div
            role="rowgroup"
            className="sx-layer"
            data-testid="body"
            data-rows={`${first}-${last}`}
            data-row-h={rowH}
            style={{ width: totalW + rowHeadW, height: bodyH }}
          >
            {bodyRowIdx.map((r) => renderRow(r, geo.top(r) - frozenH))}
            <div
              hidden={readOnly}
              className="sx-add-row"
              style={{ top: geo.total - frozenH, width: totalW + rowHeadW, height: rowH }}
            >
              <AddTip label="Add row">
                <button
                  type="button"
                  className="sx-add sx-add--row"
                  data-testid="add-row"
                  aria-label="Add row"
                  style={{ width: rowHeadW }}
                  onPointerDown={stopGrid}
                  onClick={(e) => {
                    e.stopPropagation();
                    revealEnd.current = true;
                    insertRowsAt(rowCount, 1);
                  }}
                >
                  <Plus aria-hidden="true" />
                </button>
              </AddTip>
            </div>
            <div className="sx-overlay" aria-hidden="true" style={{ zIndex: 1 }}>
              {overlayFor(Math.max(frozen, first), last, (r) => geo.top(r) - frozenH)}
            </div>
            {frozenOverlay(Math.max(frozen, first), last, (r) => geo.top(r) - frozenH, 0, bodyH)}
            {showHandles ? (
              <div className="sx-overlay" style={{ zIndex: 2 }}>
                {handlesFor(Math.max(frozen, first), last, (r) => geo.top(r) - frozenH)}
              </div>
            ) : null}
          </div>
        </div>

        <div
          className={`sx-input-wrap ${edit ? "is-editing" : "is-nav"}${docked ? " is-bar-edit" : ""}`}
          style={inputBox}
          data-testid="editor-wrap"
        >
          {isFormula && edit?.source === "cell" ? (
            <div className="sx-mirror" aria-hidden="true" data-testid="mirror">
              {mirrorSpans(segs)}
            </div>
          ) : null}
          <input
            ref={inputRef}
            className={`sx-input${isFormula && edit?.source === "cell" ? " is-formula" : ""}`}
            data-testid="cell-input"
            aria-label={
              edit
                ? `Editing ${cellPlace(headerName(edit.c), edit.r)}${edit.mode === "enter" ? "" : ", edit mode"}`
                : cellFocus
                  ? "Cell editor"
                  : "Sheet"
            }
            aria-describedby={edit && (sigHelp || columnHint) ? `${gridId}-sig` : undefined}
            aria-activedescendant={
              edit && suggestions
                ? `${acId}-${Math.min(acIndex, suggestions.items.length - 1)}`
                : !edit && !cellFocus && activeRendered
                  ? `${gridId}-cell-${active.r}-${active.c}`
                  : undefined
            }
            // Cell focus model: the editor is only reachable while editing.
            inert={cellFocus && !edit ? true : undefined}
            tabIndex={cellFocus && !edit ? -1 : undefined}
            // While editing, the editor is an APG combobox (autocomplete list); aria-expanded is not valid on a textbox.
            role={edit ? "combobox" : undefined}
            aria-autocomplete={edit ? "list" : undefined}
            aria-controls={edit && suggestions ? acId : undefined}
            aria-expanded={edit ? !!suggestions : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            inputMode={edit ? "text" : "none"}
            value={edit && edit.source === "cell" ? edit.draft : edit ? edit.draft : ""}
            onChange={(e) =>
              onInputChange(
                e.target.value,
                e.target.selectionStart ?? e.target.value.length,
                "cell",
              )
            }
            onSelect={(e) => {
              const cur = editRef.current;
              const caret = (e.target as HTMLInputElement).selectionStart ?? 0;
              if (cur && cur.source === "cell" && cur.caret !== caret) setEdit({ ...cur, caret });
            }}
            onKeyDown={(e) => onInputKeyDown(e, "cell")}
            onCopy={(e) => onCopyOrCut(e, false)}
            onCut={(e) => onCopyOrCut(e, true)}
            onPaste={onPaste}
            onBlur={(e) => {
              // Leaving the sheet commits, like every spreadsheet; moving into the bar does not.
              const next = e.relatedTarget as HTMLElement | null;
              if (editRef.current && next !== barRef.current && !next?.closest?.(".sx-root"))
                commit(null);
            }}
          />
        </div>

        {edit && suggestions && !docked ? (
          <div
            className="sx-popover"
            role="listbox"
            id={acId}
            aria-label="Suggestions"
            data-testid="autocomplete"
            data-placement={acPlacement}
            style={acStyle}
            onMouseDown={(e) => e.preventDefault()}
            onTouchEnd={(e) => {
              if (!suppressCompat.current) return;
              suppressCompat.current = false;
              e.preventDefault();
            }}
          >
            {suggestions.items.map((item, i) => (
              <div
                key={`${item.kind}${item.label}`}
                id={`${acId}-${i}`}
                role="option"
                aria-selected={
                  (!suggestions.passive || acPicked) &&
                  i === Math.min(acIndex, suggestions.items.length - 1)
                }
                className="sx-option"
                onClick={() => acceptSuggestion(i)}
              >
                {item.kind === "value" ? null : (
                  <span className="sx-option-kind">
                    {item.kind === "fn" ? "fx" : item.kind === "col" ? "col" : "name"}
                  </span>
                )}
                {optionLabel(item)}
                <span className="sx-option-detail">{item.detail}</span>
              </div>
            ))}
          </div>
        ) : null}
        {edit && columnHint && !sigHelp && !docked ? (
          <div
            className="sx-popover sx-sig"
            role="tooltip"
            id={`${gridId}-sig`}
            data-testid="column-hint"
            style={
              acPlacement === "above"
                ? { left: inputBox.left, top: inputBox.top + inputBox.height + 4 }
                : { left: inputBox.left, top: Math.max(0, inputBox.top - 58) }
            }
          >
            <div>
              Did you mean <b>{hereText(fileRef(columnHint))}</b>?
            </div>
            <div className="sx-sig-summary">{fileRef(columnHint)} is the whole column.</div>
          </div>
        ) : null}
        {edit && sigHelp && !docked ? (
          <div
            className="sx-popover sx-sig"
            role="tooltip"
            id={`${gridId}-sig`}
            data-testid="signature"
            style={
              acPlacement === "above"
                ? { left: inputBox.left, top: inputBox.top + inputBox.height + 4 }
                : { left: inputBox.left, top: Math.max(0, inputBox.top - 58) }
            }
          >
            <div>
              {sigHelp.sig.name}(
              {sigHelp.sig.params.map((p, i) => (
                <span key={p + i}>
                  {i > 0 ? ", " : ""}
                  {i === Math.min(sigHelp.arg, sigHelp.sig.params.length - 1) ||
                  (p === "…" && sigHelp.arg >= i) ? (
                    <b>{p}</b>
                  ) : (
                    p
                  )}
                </span>
              ))}
              )
            </div>
            <div className="sx-sig-summary">{sigHelp.sig.summary}</div>
          </div>
        ) : null}
        {showCallout && coarse && touchVariant === "b" && !edit ? (
          <div
            className="sx-callout"
            role="toolbar"
            aria-label="Selection actions"
            data-testid="callout"
            style={{ left: calloutLeft, top: calloutTop }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {(
              [
                ["cut", "Cut", () => void copyFromMenu(true)],
                ["copy", "Copy", () => void copyFromMenu(false)],
                ["paste", "Paste", () => void pasteFromMenu(false)],
                ["fill", "Fill", () => setFillFor(lastRange(selRef.current))],
              ] as const
            ).map(([id, label, run]) => (
              <button
                key={id}
                type="button"
                tabIndex={-1}
                data-testid={`callout-${id}`}
                onClick={() => {
                  setCallout(null);
                  run();
                }}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              tabIndex={-1}
              aria-label="More actions"
              data-testid="callout-more"
              onClick={(e) => {
                setCallout(null);
                const kind = hWholeRows ? "row" : hWholeCols ? "col" : "cell";
                openMenuAt(e.clientX, e.clientY, kind);
              }}
            >
              ⋯
            </button>
          </div>
        ) : null}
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
      {validationDialog ? (
        <RangeValidationHost
          target={validationDialog}
          sheet={sheet}
          view={view}
          columns={columns}
          defs={defs}
          onClose={() => {
            setValidationDialog(null);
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
          items={[
            ...menuItems(menu.kind, menu.col),
            ...(menu.kind === "cell" && props.cellMenuExtras?.length
              ? (["sep", ...props.cellMenuExtras] as const)
              : []),
          ]}
          onClose={(refocus) => {
            setMenu(null);
            if (refocus) focusGrid();
          }}
        />
      ) : null}
    </div>
  );
}
