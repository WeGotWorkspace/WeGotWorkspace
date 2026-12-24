// The formula bar above the SheetGrid: name box, fx and the formula with its references coloured.
import { useCallback } from "react";
import { NameBox } from "./a11y-parts";
import type { NameBoxSheets } from "./grid-shared";
import { suggestTargets, type NameBoxOption } from "./name-box-suggest";
import { FORMULA_KEYS } from "./touch";
import type { GridCore } from "./use-grid-core";
import type { GridEditing } from "./use-grid-editing";
import type { GridEdits } from "./use-grid-edits";
import type { GridMenu } from "./use-grid-menu";
import type { GridKeyboard } from "./use-grid-keyboard";
import type { GridPointer } from "./use-grid-pointer";
import type { GridViewport } from "./use-grid-viewport";
import type { GridLayout } from "./use-grid-layout";

export type GridAll = GridCore &
  GridEditing &
  GridEdits &
  GridMenu &
  GridKeyboard &
  GridPointer &
  GridViewport &
  GridLayout;

/** The name box with its suggestions; a component of its own so its hooks stay out of the render function. */
function GridNameBox({ g, sheets }: { g: GridAll; sheets?: NameBoxSheets }) {
  const { colRef, columns, focusGrid, goTo, nameBox, nameBoxRef, rowCount, sheetId } = g;
  const suggest = useCallback(
    (query: string) =>
      suggestTargets(query, {
        columns: columns.map((col, c) => ({
          ref: col.ref,
          label: colRef(c),
          name: col.name,
        })),
        rowCount,
        sheets: sheets?.sheets ?? [],
        currentSheetId: sheetId,
      }),
    [colRef, columns, rowCount, sheetId, sheets?.sheets],
  );
  const onPick = useCallback(
    (option: NameBoxOption) => {
      if (option.kind === "sheet" && option.sheetId) sheets?.onGoToSheet(option.sheetId);
      else if (option.target) goTo(option.target);
    },
    [goTo, sheets],
  );
  return (
    <NameBox
      inputRef={nameBoxRef}
      value={nameBox}
      onGo={goTo}
      onLeave={focusGrid}
      suggest={suggest}
      onPick={onPick}
    />
  );
}

/** Rendered inside SheetGrid (a plain function, not a component: no remount, refs stay). */
export function renderFormulaBar(g: GridAll, nameBoxSheets?: NameBoxSheets) {
  const {
    acId,
    acIndex,
    acceptSuggestion,
    barIsFormula,
    barMirrorRef,
    barPointer,
    barRef,
    barSegs,
    barSlotRef,
    barValue,
    cancel,
    chromeInset,
    commit,
    dockH,
    dockTop,
    docked,
    editRef,
    inputRef,
    insertSymbol,
    mirrorSpans,
    onInputChange,
    onInputKeyDown,
    optionLabel,
    setEdit,
    sigHelp,
    startEdit,
    suggestions,
    syncBarMirror,
    vv,
  } = g;
  return (
    <div
      ref={barSlotRef}
      className={`sx-bar-slot${chromeInset > 0 ? " is-overlay" : ""}`}
      style={{
        ...(docked ? { height: 41 } : null),
        ...(chromeInset > 0 ? { top: chromeInset } : null),
      }}
    >
      <div
        className={docked ? "sx-dock" : "sx-bar-host"}
        data-testid="dock"
        data-docked={docked ? "true" : undefined}
        style={docked ? { left: vv.left, width: vv.width, top: dockTop, height: dockH } : undefined}
      >
        {docked && sigHelp ? (
          <div className="sx-dock-sig" role="tooltip" data-testid="signature">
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
        ) : null}
        {docked && suggestions && suggestions.items.length > 0 ? (
          // Phone: suggestions are chips in the dock, so no list covers the cell being edited.
          <div
            className="sx-dock-keys is-suggestions"
            role="listbox"
            aria-orientation="horizontal"
            id={acId}
            aria-label="Suggestions"
            data-testid="autocomplete"
            data-placement="dock"
          >
            {suggestions.items.map((item, i) => (
              <div
                key={`${item.kind}${item.label}`}
                id={`${acId}-${i}`}
                role="option"
                aria-selected={i === Math.min(acIndex, suggestions.items.length - 1)}
                className="sx-chip"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => acceptSuggestion(i)}
              >
                {optionLabel(item)}
              </div>
            ))}
          </div>
        ) : docked ? (
          <div className="sx-dock-keys" role="toolbar" aria-label="Formula symbols">
            {FORMULA_KEYS.map((k) => (
              <button
                type="button"
                tabIndex={-1}
                key={k}
                className="sx-dock-key"
                data-testid={`key-${k}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertSymbol(k)}
              >
                {k}
              </button>
            ))}
          </div>
        ) : null}
        <div className="sx-bar">
          <GridNameBox g={g} sheets={nameBoxSheets} />
          <span className="sx-fx" aria-hidden="true">
            fx
          </span>
          <div className="sx-bar-field">
            {barIsFormula ? (
              <div
                ref={barMirrorRef}
                className="sx-bar-mirror"
                aria-hidden="true"
                data-testid="bar-mirror"
              >
                {mirrorSpans(barSegs)}
              </div>
            ) : null}
            <input
              ref={barRef}
              className={`sx-bar-input${barIsFormula ? " is-formula" : ""}`}
              onScroll={syncBarMirror}
              onKeyUp={syncBarMirror}
              data-testid="formula-bar"
              aria-label="Formula bar"
              value={barValue}
              onPointerDown={() => {
                barPointer.current = true;
              }}
              onFocus={() => {
                // Spike 8: only a click starts editing. Tabbing through the bar (screen reader users
                // exploring the toolbar) must not open the cell editor; typing does (onChange).
                if (editRef.current) setEdit({ ...editRef.current, source: "bar" });
                else if (barPointer.current) startEdit("edit", undefined, "bar");
                barPointer.current = false;
              }}
              onChange={(e) =>
                onInputChange(
                  e.target.value,
                  e.target.selectionStart ?? e.target.value.length,
                  "bar",
                )
              }
              onSelect={(e) => {
                const cur = editRef.current;
                const caret = (e.target as HTMLInputElement).selectionStart ?? 0;
                if (cur && cur.source === "bar" && cur.caret !== caret) setEdit({ ...cur, caret });
              }}
              onKeyDown={(e) => onInputKeyDown(e, "bar")}
              onBlur={(e) => {
                // iOS "Done", or a tap that moves focus out of the sheet, ends the edit.
                const next = e.relatedTarget as HTMLElement | null;
                if (
                  editRef.current?.source === "bar" &&
                  next !== inputRef.current &&
                  !next?.closest?.(".sx-root")
                )
                  commit(null);
              }}
              enterKeyHint={docked ? "enter" : undefined}
            />
          </div>
          {docked ? (
            <>
              <button
                type="button"
                tabIndex={-1}
                className="sx-dock-btn"
                aria-label="Cancel edit"
                data-testid="dock-cancel"
                onMouseDown={(e) => e.preventDefault()}
                onClick={cancel}
              >
                ✕
              </button>
              <button
                type="button"
                tabIndex={-1}
                className="sx-dock-btn is-primary"
                aria-label="Save cell"
                data-testid="dock-commit"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => commit(null)}
              >
                ✓
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
