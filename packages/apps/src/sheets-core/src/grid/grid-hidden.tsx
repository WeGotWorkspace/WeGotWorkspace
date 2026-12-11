// #2657: the chip on the border where rows or columns are hidden; one click shows them again.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { forwardRef, useState, type ButtonHTMLAttributes, type CSSProperties } from "react";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/ui/tooltip";

/** A run of hidden columns: `at` is the index of the first hidden column. */
export type HiddenRun = { at: number; ids: string[]; names: string[] };

export function hiddenColumnRuns(
  columns: readonly { colId: string; hidden?: boolean; name?: string; ref: string }[],
): HiddenRun[] {
  const runs: HiddenRun[] = [];
  columns.forEach((col, c) => {
    if (!col.hidden) return;
    const last = runs[runs.length - 1];
    if (last && last.at + last.ids.length === c) {
      last.ids.push(col.colId);
      last.names.push(col.name || col.ref);
    } else runs.push({ at: c, ids: [col.colId], names: [col.name || col.ref] });
  });
  return runs;
}

/** "Show Prijs", "Show Prijs and Aantal", "Show 3 columns". */
/**
 * The hidden runs a visible row carries a chip for: the run right above it, and the run right
 * below it when that reaches the end of the sheet. Both can apply to the same row.
 */
export function hiddenRowMarks(
  hidden: ReadonlySet<number>,
  r: number,
  rowCount: number,
): { first: number; count: number; end: boolean }[] {
  const runs: { first: number; count: number; end: boolean }[] = [];
  if (hidden.size === 0) return runs;
  if (r > 0 && hidden.has(r - 1)) {
    let start = r - 1;
    while (hidden.has(start - 1)) start -= 1;
    runs.push({ first: start, count: r - start, end: false });
  }
  if (hidden.has(r + 1)) {
    let end = r + 1;
    while (hidden.has(end)) end += 1;
    if (end >= rowCount) runs.push({ first: r + 1, count: end - r - 1, end: true });
  }
  return runs;
}

export function showColumnsLabel(names: readonly string[]): string {
  if (names.length === 1) return `Show ${names[0]}`;
  if (names.length === 2) return `Show ${names[0]} and ${names[1]}`;
  return `Show ${names.length} columns`;
}

/** "Show row 4", "Show 3 rows". */
export function showRowsLabel(first: number, count: number): string {
  return count === 1 ? `Show row ${first + 1}` : `Show ${count} rows`;
}

type ChipProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tip: string;
  count: number;
};

/** The chip button with its tooltip; forwards what a menu trigger hands it. */
const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  { tip, count, children: _children, ...props },
  ref,
) {
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button ref={ref} type="button" data-count={count > 1 ? count : undefined} {...props}>
            <ChevronLeft aria-hidden="true" />
            {count > 1 ? <span className="sx-showchip__n">{count}</span> : null}
            <ChevronRight aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{tip}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
});

export type HiddenMenu = {
  heading: string;
  entries: { id: string; label: string }[];
};

/**
 * The chip on the border where rows or columns are hidden. One hidden: a click shows it. Several:
 * a click opens a menu with one row per hidden one and "Show all". With view or comment rights
 * the menu opens too, but its rows are disabled.
 */
export function ShowHiddenChip({
  label,
  axis,
  edge,
  style,
  onShow,
  testId,
  count = 1,
  menu,
  readOnly = false,
  menuOpen = false,
  onMenuOpenChange,
}: {
  label: string;
  axis: "col" | "row";
  /** At the start or the end of the sheet: the chip sits inside the first or last header. */
  edge?: "start" | "end";
  style?: CSSProperties;
  /** Without ids: all of this run. */
  onShow: (ids?: string[]) => void;
  testId: string;
  count?: number;
  menu?: HiddenMenu;
  readOnly?: boolean;
  /** The menu is open on this chip (the grid owns the state: it outlives a chip that moves). */
  menuOpen?: boolean;
  onMenuOpenChange?: (open: boolean) => void;
}) {
  const common = {
    className: `sx-showchip is-${axis}${edge ? ` is-${edge}` : ""}`,
    "data-testid": testId,
    "aria-label": label,
    tip: label,
    count,
    style,
    onPointerDown: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  };
  if (!menu || (count < 2 && !readOnly && !menuOpen))
    return (
      <Chip
        {...common}
        onClick={(e) => {
          e.stopPropagation();
          onShow();
        }}
      />
    );
  return (
    <span style={{ display: "contents" }} {...keepFromGrid}>
      <DropdownMenu
        align="start"
        open={menuOpen}
        onOpenChange={(next) => onMenuOpenChange?.(next)}
        trigger={<Chip {...common} onClick={(e) => e.stopPropagation()} />}
        items={[
          { type: "heading", id: "heading", label: menu.heading },
          // One click shows that one and the menu stays, so several can follow at once.
          ...menu.entries.map((entry, i) => ({
            id: entry.id,
            label: entry.label,
            disabled: readOnly,
            keepOpen: true,
            onClick: () => {
              onShow([entry.id]);
              if (menu.entries.length > 1) focusMenuItem(i);
            },
          })),
          { type: "separator" as const, id: "sep" },
          {
            id: "all",
            label: "Show all",
            disabled: readOnly,
            onClick: () => {
              onShow();
              onMenuOpenChange?.(false);
            },
          },
        ]}
      />
    </span>
  );
}

/** Ids the open menu was opened on; null when closed. Held by the grid, not the chip. */
export function useHiddenMenu() {
  const [openIds, setOpenIds] = useState<string[] | null>(null);
  return { openIds, setOpenIds };
}

/**
 * What the open menu lists, in file order: the ids it was opened on plus the chip's own run
 * (so a colleague hiding next to it shows up), minus whatever is shown now. `ownerId` is the
 * first of them: the chip whose run holds it carries the menu.
 */
export function openMenuEntries<T extends { id: string; hidden: boolean }>(
  inOrder: readonly T[],
  openIds: readonly string[] | null,
  runIds: readonly string[],
): T[] {
  if (!openIds) return [];
  const want = new Set([...openIds, ...runIds]);
  return inOrder.filter((x) => x.hidden && want.has(x.id));
}

/** After an item left the list, focus lands on the one that took its place. */
export function focusMenuItem(index: number): void {
  const go = () => {
    // The timer can fire after the page (or a test's DOM) is gone.
    if (typeof document === "undefined") return;
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'),
    );
    rows[Math.min(index, rows.length - 1)]?.focus();
  };
  requestAnimationFrame(() => requestAnimationFrame(go));
  // The chip carrying the menu can change (the run split): once more after it has moved.
  setTimeout(go, 120);
}

/** The menu emptied: focus goes to the header of what was shown last. */
export function focusHeader(selector: string): void {
  setTimeout(() => {
    if (typeof document === "undefined") return;
    document.querySelector<HTMLElement>(selector)?.focus();
  }, 80);
}

/**
 * The menu is portaled, but React still bubbles its events to the grid that holds the chip:
 * the grid's pointer handler took the pointer on a menu row's pointerdown, so the click never
 * reached the row ("Show all" did nothing), and its keys moved the selection. Stop them here.
 */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
export const keepFromGrid = {
  onPointerDown: stop,
  onMouseDown: stop,
  onClick: stop,
  onDoubleClick: stop,
  onContextMenu: stop,
  onKeyDown: stop,
};
