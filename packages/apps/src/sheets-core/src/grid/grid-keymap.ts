import type { KeyboardEvent } from "react";

/** What a key on the grid (not in the cell editor) asks for. */
export type GridKeyAction =
  | { kind: "move"; rows: number; cols: number; extend: boolean }
  | { kind: "jump"; to: "row-start" | "row-end" | "sheet-start" | "sheet-end"; extend: boolean }
  | { kind: "page"; direction: -1 | 1; extend: boolean }
  | { kind: "edit"; initial?: string }
  | { kind: "clear" }
  | { kind: "style"; mark: "bold" | "italic" }
  | { kind: "select-all" }
  | { kind: "select-column" }
  | { kind: "select-row" };

/**
 * The grid keymap (suite keymap + spreadsheet habits): arrows move, Shift grows the
 * range, Ctrl/⌘+arrow jumps to the edge, Enter and F2 edit, typing replaces the cell,
 * Delete/Backspace clears the range, Ctrl+Space / Shift+Space select the column / row. Tab is not taken: it leaves the grid (no trap).
 */
export function gridKeyAction(event: KeyboardEvent): GridKeyAction | null {
  const mod = event.ctrlKey || event.metaKey;
  const extend = event.shiftKey;
  switch (event.key) {
    case "ArrowUp":
      return mod
        ? { kind: "jump", to: "sheet-start", extend }
        : { kind: "move", rows: -1, cols: 0, extend };
    case "ArrowDown":
      return mod
        ? { kind: "jump", to: "sheet-end", extend }
        : { kind: "move", rows: 1, cols: 0, extend };
    case "ArrowLeft":
      return mod
        ? { kind: "jump", to: "row-start", extend }
        : { kind: "move", rows: 0, cols: -1, extend };
    case "ArrowRight":
      return mod
        ? { kind: "jump", to: "row-end", extend }
        : { kind: "move", rows: 0, cols: 1, extend };
    case "Home":
      return { kind: "jump", to: mod ? "sheet-start" : "row-start", extend };
    case "End":
      return { kind: "jump", to: mod ? "sheet-end" : "row-end", extend };
    case "PageUp":
      return { kind: "page", direction: -1, extend };
    case "PageDown":
      return { kind: "page", direction: 1, extend };
    case "Enter":
    case "F2":
      return { kind: "edit" };
    case "Delete":
    case "Backspace":
      return { kind: "clear" };
    default:
      break;
  }
  if (event.key === " " && mod) return { kind: "select-column" };
  if (event.key === " " && event.shiftKey) return { kind: "select-row" };
  if (mod && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === "b") return { kind: "style", mark: "bold" };
    if (key === "i") return { kind: "style", mark: "italic" };
    if (key === "a") return { kind: "select-all" };
    return null;
  }
  if (event.key.length === 1 && !event.altKey) return { kind: "edit", initial: event.key };
  return null;
}
