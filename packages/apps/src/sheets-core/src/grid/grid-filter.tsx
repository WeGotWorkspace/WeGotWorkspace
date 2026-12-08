// #2654: a column's filter: the funnel in its header and the popover with the value list.
import { Funnel } from "lucide-react";
import { useMemo, useState } from "react";
import { Checkbox } from "@/ui/checkbox";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import {
  BLANK_VALUE,
  distinctValues,
  filteredColumnIds,
  searchValues,
  withExcluded,
  type SheetFilter,
} from "../filter/filter";
import { sheetsLabels as labels } from "../sheets-labels";
import { keepFromGrid } from "./grid-hidden";

export type ColumnFilterProps = {
  c: number;
  columns: readonly { colId: string; name?: string; ref: string }[];
  rowCount: number;
  filter: SheetFilter;
  setFilter: (next: SheetFilter) => void;
  textAt: (r: number, c: number) => string;
  keep: (r: number) => boolean;
};

/** The funnel button of a column header; filled when the column is filtered. */
export function ColumnFilterButton(props: ColumnFilterProps) {
  const { c, columns, filter } = props;
  const colId = columns[c]!.colId;
  const name = columns[c]!.name || columns[c]!.ref;
  const [open, setOpen] = useState(false);
  const active = filteredColumnIds(filter).includes(colId);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={`sx-filter-btn${active ? " is-active" : ""}`}
          data-testid={`filter-${c}`}
          aria-label={labels.filterColumn(name)}
          title={labels.filterColumn(name)}
          // The header's own pointer handling would select the column.
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <Funnel aria-hidden />
        </button>
      </PopoverTrigger>
      {open ? (
        <PopoverContent align="start" frost className="sx-filter-pop" {...keepFromGrid}>
          <ValueList {...props} />
        </PopoverContent>
      ) : null}
    </Popover>
  );
}

function ValueList({ c, columns, rowCount, filter, setFilter, textAt, keep }: ColumnFilterProps) {
  const colIds = useMemo(() => columns.map((col) => col.colId), [columns]);
  const colId = colIds[c]!;
  const [search, setSearch] = useState("");
  const all = useMemo(
    () => distinctValues(rowCount, colIds, c, filter, textAt, keep),
    [rowCount, colIds, c, filter, textAt, keep],
  );
  const shown = searchValues(all, search);
  const off = new Set(filter?.excluded[colId] ?? []);
  const write = (next: Iterable<string>) => setFilter(withExcluded(filter, colId, [...next]));
  const toggle = (value: string) => {
    const next = new Set(off);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    write(next);
  };
  // Select all and Clear act on what the search shows (all of it without a search).
  const setShown = (on: boolean) => {
    const next = new Set(off);
    for (const v of shown) {
      if (on) next.delete(v.value);
      else next.add(v.value);
    }
    write(next);
  };
  return (
    <div className="sx-filter" data-testid="filter-popover">
      <Input
        variant="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={labels.filterSearch}
        aria-label={labels.filterSearch}
        autoFocus
      />
      <div className="sx-filter__bulk">
        <button type="button" data-testid="filter-select-all" onClick={() => setShown(true)}>
          {labels.filterSelectAll}
        </button>
        <button type="button" data-testid="filter-clear" onClick={() => setShown(false)}>
          {labels.filterClear}
        </button>
      </div>
      <ul className="sx-filter__list" role="group" aria-label={labels.filterColumn("")}>
        {shown.length === 0 ? <li className="sx-filter__empty">{labels.filterNoMatch}</li> : null}
        {shown.map((v) => (
          <li key={v.value}>
            <label className="sx-filter__item">
              <Checkbox
                size="sm"
                checked={!off.has(v.value)}
                onCheckedChange={() => toggle(v.value)}
              />
              <span className="sx-filter__text">
                {v.value === BLANK_VALUE ? labels.filterBlanks : v.value}
              </span>
              <span className="sx-filter__count">{v.count}</span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}
