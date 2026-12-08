// #2657: the chip on the border where rows or columns are hidden; one click shows them again.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { Eye } from "lucide-react";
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
  entries: { id: string; label: ReactNode }[];
};

/** "D · Prijs" with the letter muted. */
export const columnEntryLabel = (letter: string, name: string): ReactNode => (
  <>
    <span className="text-muted-foreground">{letter}</span>
    {` · ${name}`}
  </>
);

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
  if (!menu || (count < 2 && !readOnly))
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
    <DropdownMenu
      align="start"
      trigger={<Chip {...common} onClick={(e) => e.stopPropagation()} />}
      items={[
        { type: "heading", id: "heading", label: menu.heading },
        ...menu.entries.map((entry) => ({
          id: entry.id,
          label: entry.label,
          badge: <Eye aria-hidden className="size-4" />,
          disabled: readOnly,
          onClick: () => onShow([entry.id]),
        })),
        { type: "separator" as const, id: "sep" },
        { id: "all", label: "Show all", disabled: readOnly, onClick: () => onShow() },
      ]}
    />
  );
}
