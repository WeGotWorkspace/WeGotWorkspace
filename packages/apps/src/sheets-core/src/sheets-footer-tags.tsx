import type { ReactNode } from "react";
import { Tag } from "@/tag/src/tag";
import { SheetsAggregateTag } from "@/sheets-core/src/sheets-aggregate-tag";
import { SheetsCellTypeTag } from "@/sheets-core/src/sheets-cell-type-tag";
import { SheetsSizeTag } from "@/sheets-core/src/sheets-size-tag";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { SelectionStatus } from "@/sheets-core/src/grid/sheet-grid";
import type { SheetsFormatState } from "@/sheets-core/src/use-sheets-commands";

/** The chips at the start of the footer: size, selection total, the cell's type, CSV, extras. */
export function SheetsFooterTags({
  rows,
  columns,
  status,
  format,
  state,
  csv,
  labels,
  extra,
}: {
  rows: number;
  columns: number;
  status: SelectionStatus;
  format: (value: number) => string;
  state: SheetsFormatState;
  csv: boolean;
  labels: SheetsLabels;
  extra?: ReactNode;
}) {
  return (
    <>
      <SheetsSizeTag rows={rows} columns={columns} labels={labels} />
      <SheetsAggregateTag status={status} format={format} labels={labels} />
      <SheetsCellTypeTag state={state} labels={labels} />
      {csv ? <Tag label={labels.csvTag} /> : null}
      {extra}
    </>
  );
}
