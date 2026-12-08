// #2657: the chip on the border where rows or columns are hidden; one click shows them again.
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CSSProperties } from "react";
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

export function ShowHiddenChip({
  label,
  axis,
  edge,
  style,
  onShow,
  testId,
  count = 1,
}: {
  label: string;
  axis: "col" | "row";
  /** At the start or the end of the sheet: the chip sits inside the first or last header. */
  edge?: "start" | "end";
  style?: CSSProperties;
  onShow: () => void;
  testId: string;
  /** How many are hidden here: more than one shows the number between the arrows. */
  count?: number;
}) {
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className={`sx-showchip is-${axis}${edge ? ` is-${edge}` : ""}`}
            data-testid={testId}
            aria-label={label}
            data-count={count > 1 ? count : undefined}
            style={style}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onShow();
            }}
          >
            <ChevronLeft aria-hidden="true" />
            {count > 1 ? <span className="sx-showchip__n">{count}</span> : null}
            <ChevronRight aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
