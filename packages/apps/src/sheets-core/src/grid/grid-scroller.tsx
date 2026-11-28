import { Plus } from "lucide-react";
import { lastRange } from "./selection";
import { cellPlace } from "./a11y";
import { AddTip } from "./grid-row";
import type { GridCtx } from "./sheet-grid-context";

/** The scroller: sticky header and frozen rows, then the body rows, with their overlays. */
export function renderScroller(g: GridCtx) {
  const {
    HEAD,
    HEADER_H,
    bodyH,
    bodyRowIdx,
    bodyRows,
    colCount,
    colHead,
    drag,
    drop,
    first,
    frozen,
    frozenCols,
    frozenH,
    frozenOverlay,
    frozenW,
    gridId,
    hRange,
    hWholeCols,
    handle,
    handlesFor,
    insertColsAt,
    insertRowsAt,
    last,
    lefts,
    onAtClick,
    onContextMenu,
    onDoubleClick,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    overlayFor,
    renderRow,
    resizer,
    revealEnd,
    rowCount,
    rowH,
    rowHeadW,
    scroll,
    scrollerRef,
    setDrop,
    setFillPreview,
    showHandles,
    stopGrid,
    suppressCompat,
    topInset,
    totalW,
    view,
    visCols,
  } = g;
  return (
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
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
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
      onDoubleClick={onDoubleClick}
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
        {Array.from({ length: frozen }, (_, r) => renderRow(r, HEAD + r * rowH))}
        {frozen > 0 ? (
          <div
            className="sx-overlay"
            aria-hidden="true"
            style={{ top: HEAD, height: frozenH, zIndex: 1 }}
          >
            {overlayFor(0, frozen - 1, (r) => r * rowH)}
          </div>
        ) : null}
        {frozen > 0 ? frozenOverlay(0, frozen - 1, (r) => r * rowH, HEAD, frozenH) : null}
        {frozen > 0 && showHandles ? (
          <div className="sx-overlay" style={{ top: HEAD, height: frozenH, zIndex: 2 }}>
            {handlesFor(0, frozen - 1, (r) => r * rowH)}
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
        {bodyRowIdx.map((r) => renderRow(r, (r - frozen) * rowH))}
        <div
          className="sx-add-row"
          style={{ top: bodyRows * rowH, width: totalW + rowHeadW, height: rowH }}
        >
          <AddTip label="Add a row at the end">
            <button
              type="button"
              className="sx-add sx-add--row"
              data-testid="add-row"
              onPointerDown={stopGrid}
              onClick={(e) => {
                e.stopPropagation();
                revealEnd.current = true;
                insertRowsAt(rowCount, 1);
              }}
            >
              <Plus aria-hidden="true" />
              Add row
            </button>
          </AddTip>
        </div>
        <div className="sx-overlay" aria-hidden="true" style={{ zIndex: 1 }}>
          {overlayFor(Math.max(frozen, first), last, (r) => (r - frozen) * rowH)}
        </div>
        {frozenOverlay(Math.max(frozen, first), last, (r) => (r - frozen) * rowH, 0, bodyH)}
        {showHandles ? (
          <div className="sx-overlay" style={{ zIndex: 2 }}>
            {handlesFor(Math.max(frozen, first), last, (r) => (r - frozen) * rowH)}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The cell editor, its suggestions and signature help, and the variant B callout. */
export function renderEditorLayer(g: GridCtx) {
  const {
    acId,
    acIndex,
    acPicked,
    acPlacement,
    acStyle,
    acceptSuggestion,
    active,
    activeRendered,
    barRef,
    calloutLeft,
    calloutTop,
    cellFocus,
    coarse,
    commit,
    copyFromMenu,
    docked,
    edit,
    editRef,
    gridId,
    hWholeCols,
    hWholeRows,
    headerName,
    inputBox,
    inputRef,
    isFormula,
    mirrorSpans,
    onCopyOrCut,
    onInputChange,
    onInputKeyDown,
    onPaste,
    openMenuAt,
    optionLabel,
    pasteFromMenu,
    rowH,
    segs,
    selRef,
    setCallout,
    setEdit,
    setFillFor,
    showCallout,
    sigHelp,
    suggestions,
    suppressCompat,
    touchVariant,
  } = g;
  return (
    <>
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
          aria-describedby={edit && sigHelp ? `${gridId}-sig` : undefined}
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
            onInputChange(e.target.value, e.target.selectionStart ?? e.target.value.length, "cell")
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
              <span className="sx-option-kind">
                {item.kind === "fn" ? "fx" : item.kind === "col" ? "col" : "name"}
              </span>
              {optionLabel(item)}
              <span className="sx-option-detail">{item.detail}</span>
            </div>
          ))}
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
              ? { left: inputBox.left, top: inputBox.top + rowH + 4 }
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
    </>
  );
}
