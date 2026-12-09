import type { SheetsCommands } from "@/sheets-core/src/use-sheets-commands";

export type ShortcutRow = { label: string; keys: string[] };
export type ShortcutGroup = { id: string; title: string; rows: ShortcutRow[] };

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Platform spelling of the modifier chords (⌘⇧ on a Mac, Ctrl+Shift+ elsewhere). */
function keyNames(mac: boolean) {
  return {
    mod: mac ? "⌘" : "Ctrl+",
    shift: mac ? "⇧" : "Shift+",
    alt: mac ? "⌥" : "Alt+",
  };
}

/**
 * Every key the Sheets app answers, grouped as in the shortcuts dialog. The grid rows
 * mirror the grid's own key map (`grid/sheet-grid.tsx` navKey / editKey); the format rows
 * are handled by `matchFormatShortcut` in the workspace.
 */
export function sheetsShortcutGroups(mac = isMac()): ShortcutGroup[] {
  const { mod, shift, alt } = keyNames(mac);
  return [
    {
      id: "move",
      title: "Move and select",
      rows: [
        { label: "Move one cell", keys: ["↑ ↓ ← →"] },
        { label: "Jump to the edge of the data", keys: [`${mod}↑ ↓ ← →`] },
        { label: "Extend the selection", keys: [`${shift}↑ ↓ ← →`] },
        { label: "Extend to the edge of the data", keys: [`${mod}${shift}↑ ↓ ← →`] },
        { label: "Start / end of the row", keys: ["Home", "End"] },
        { label: "First / last cell", keys: [`${mod}Home`, `${mod}End`] },
        { label: "One screen up / down", keys: ["Page Up", "Page Down"] },
        { label: "Next / previous cell in the selection", keys: ["Tab", `${shift}Tab`] },
        { label: "Select the whole row", keys: [`${shift}Space`] },
        { label: "Select the whole column", keys: ["Ctrl+Space"] },
        { label: "Select all", keys: [`${mod}A`] },
        { label: "Go to a cell (name box)", keys: ["Ctrl+G", "F6"] },
      ],
    },
    {
      id: "edit",
      title: "Edit",
      rows: [
        { label: "Edit the cell", keys: ["Enter", "F2"] },
        { label: "Replace the cell", keys: ["Start typing"] },
        { label: "Find", keys: [`${mod}F`] },
        { label: "Find and replace", keys: [mac ? `${mod}${shift}H` : "Ctrl+H"] },
        { label: "Insert a link", keys: [`${mod}K`] },
        { label: "Open the link of the cell", keys: [`${mod}Enter`] },
        { label: "Show the allowed values", keys: [`${alt}↓`] },
        { label: "Save and move down / up", keys: ["Enter", `${shift}Enter`] },
        { label: "Save and move right / left", keys: ["Tab", `${shift}Tab`] },
        { label: "Cancel the edit", keys: ["Esc"] },
        { label: "Switch point and edit mode", keys: ["F2"] },
        { label: "Pick a cell while typing a formula", keys: ["↑ ↓ ← →", `${shift}↑ ↓ ← →`] },
        { label: "Take the suggested function", keys: ["Tab", "Enter"] },
        { label: "Clear the cells", keys: ["Delete", "Backspace"] },
        { label: "Undo / redo (your own edits)", keys: [`${mod}Z`, `${mod}${shift}Z`] },
      ],
    },
    {
      id: "clipboard",
      title: "Copy and fill",
      rows: [
        { label: "Cut / copy / paste", keys: [`${mod}X`, `${mod}C`, `${mod}V`] },
        { label: "Paste values only", keys: [`${mod}${shift}V`] },
        { label: "Fill down / right", keys: [`${mod}D`, `${mod}R`] },
        { label: "Fill a series", keys: ["Drag the fill handle"] },
      ],
    },
    {
      id: "rows",
      title: "Rows and columns",
      rows: [
        {
          label: "Insert rows above (columns when whole columns are selected)",
          keys: [`${mod}${alt}=`],
        },
        { label: "Delete rows (columns when whole columns are selected)", keys: [`${mod}${alt}-`] },
        { label: "Move rows up / down", keys: [`${alt}${shift}↑`, `${alt}${shift}↓`] },
        { label: "Move columns left / right", keys: [`${alt}${shift}←`, `${alt}${shift}→`] },
        { label: "Open the cell menu", keys: [`${shift}F10`, "Menu"] },
      ],
    },
    {
      id: "format",
      title: "Format",
      rows: [
        { label: "Bold / italic", keys: [`${mod}B`, `${mod}I`] },
        { label: "Strikethrough", keys: [`${mod}${shift}X`] },
        {
          label: "Align left / centre / right",
          keys: [`${mod}${shift}L`, `${mod}${shift}E`, `${mod}${shift}R`],
        },
        {
          label: "Number / currency / percent",
          keys: [`${mod}${shift}1`, `${mod}${shift}4`, `${mod}${shift}5`],
        },
      ],
    },
    {
      id: "app",
      title: "App",
      rows: [
        { label: "Where is everyone?", keys: [`${alt}${shift}P`] },
        { label: "Keyboard shortcuts", keys: [`${mod}/`] },
      ],
    },
  ];
}

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/**
 * The format-bar chords the grid itself doesn't know. Returns the command to run, or
 * undefined to let the key through. ⌘ on a Mac, Ctrl elsewhere (never both).
 */
export function matchFormatShortcut(
  event: KeyLike,
  commands: SheetsCommands,
  mac = isMac(),
): (() => void) | undefined {
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey) return undefined;
  if (!event.shiftKey) {
    if (event.code === "KeyB") return () => commands.toggleStyle("bold");
    if (event.code === "KeyI") return () => commands.toggleStyle("italic");
    return undefined;
  }
  switch (event.code) {
    case "KeyX":
      return () => commands.toggleStyle("strikethrough");
    case "KeyL":
      return () => commands.align("left");
    case "KeyE":
      return () => commands.align("center");
    case "KeyR":
      return () => commands.align("right");
    case "Digit1":
      return () => commands.setType("number");
    case "Digit4":
      return () => commands.setType("currency");
    case "Digit5":
      return () => commands.setType("percent");
    default:
      return undefined;
  }
}

/** ⌘/ (Ctrl+/ elsewhere) opens the shortcuts dialog. */
export function isShortcutsHelpKey(event: KeyLike, mac = isMac()): boolean {
  const mod = mac ? event.metaKey : event.ctrlKey;
  return mod && !event.altKey && (event.key === "/" || event.code === "Slash");
}
