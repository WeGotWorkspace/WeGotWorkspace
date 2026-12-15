import { useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { Tag } from "@/tag/src/tag";
import type { SelectionStatus } from "@/sheets-core/src/grid/sheet-grid";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

export const AGGREGATES = ["sum", "average", "min", "max", "count"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

/** The choice is this device's, like other view preferences; it survives a reload. */
export const SHEETS_AGGREGATE_KEY = "wgw.ui.sheets.aggregate";

function readAggregate(): Aggregate {
  try {
    const raw = window.localStorage.getItem(SHEETS_AGGREGATE_KEY);
    return (AGGREGATES as readonly string[]).includes(raw ?? "") ? (raw as Aggregate) : "sum";
  } catch {
    return "sum";
  }
}

function writeAggregate(next: Aggregate) {
  try {
    window.localStorage.setItem(SHEETS_AGGREGATE_KEY, next);
  } catch {
    // Private mode can reject the write; this tab keeps the choice.
  }
}

/** The value for one aggregate, or null when the selection has no numbers for it. */
export function aggregateValue(kind: Aggregate, status: SelectionStatus): number | null {
  if (kind === "count")
    return status.bools > 0 && status.bools === status.count ? status.checked : status.count;
  if (status.nums === 0) return null;
  if (kind === "sum") return status.sum;
  if (kind === "average") return status.sum / status.nums;
  return kind === "min" ? status.min : status.max;
}

/**
 * One footer tag for a selection of two or more cells: Sum by default, a menu for Average,
 * Min, Max and Count. A text-only selection shows Count, whatever was chosen.
 */
export function SheetsAggregateTag({
  status,
  format,
  labels = sheetsLabels,
}: {
  status: SelectionStatus;
  format: (value: number) => string;
  labels?: SheetsLabels;
}) {
  const [chosen, setChosen] = useState<Aggregate>(readAggregate);
  if (status.count < 2) return null;
  const kind: Aggregate = aggregateValue(chosen, status) === null ? "count" : chosen;
  const name = (k: Aggregate) =>
    k === "count" && status.bools > 0 && status.bools === status.count
      ? labels.aggregateChecked
      : labels.aggregateName[k];
  const text = (k: Aggregate) => {
    const value = aggregateValue(k, status);
    return value === null ? null : k === "count" ? value.toLocaleString() : format(value);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="sheets-aggregate-tag"
        data-testid="sheets-aggregate"
        aria-label={labels.aggregateMenu(name(kind), text(kind) ?? "")}
      >
        <Tag
          label={`${name(kind)} ${text(kind)}`}
          end={<ChevronDown aria-hidden className="size-3" />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="min-w-44">
        <DropdownMenuRadioGroup
          value={kind}
          onValueChange={(next) => {
            setChosen(next as Aggregate);
            writeAggregate(next as Aggregate);
          }}
        >
          {AGGREGATES.map((k) => {
            const value = text(k);
            return (
              <DropdownMenuRadioItem key={k} value={k} disabled={value === null}>
                <span className="flex-1 pe-6">{name(k)}</span>
                <span className="text-muted-foreground tabular-nums">{value ?? "–"}</span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
