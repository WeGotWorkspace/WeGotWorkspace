import { useEffect, useState } from "react";
import { Button } from "@/button/src/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import {
  defaultPrintOptions,
  PRINT_WARN_ROWS,
  type PrintOptions,
  type PrintOrientation,
  type PrintPageSize,
} from "@/sheets-core/src/sheets-print";
import { SettingsSelectRow, SettingsSwitchRow } from "./sheets-settings-fields";

const PAGE_SIZES: { value: PrintPageSize; label: string }[] = [
  { value: "a4", label: "A4" },
  { value: "a3", label: "A3" },
  { value: "letter", label: "Letter" },
  { value: "legal", label: "Legal" },
];

export type SheetsPrintDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Rows in the sheet: a long one gets a warning before it prints. */
  rowCount: number;
  /** The sheet has hidden columns or rows: only then the switch is offered. */
  hasHidden: boolean;
  /** The sheet has a filter on (#2654): only then the switch for it is offered. */
  hasFilter?: boolean;
  /** Build the print frame ahead: on open and on every change of the options. */
  onPrepare: (options: PrintOptions) => void;
  /** Dropped unused (cancel, close). */
  onDiscard: () => void;
  /** Runs synchronously in the Print tap, so iOS allows the browser's dialog. */
  onPrint: (options: PrintOptions) => void;
  labels?: SheetsLabels;
};

/** Print options (page size, orientation, fit to width): a one-off action, Print and Cancel. */
export function SheetsPrintDialog({
  open,
  onOpenChange,
  rowCount,
  hasHidden,
  hasFilter = false,
  onPrepare,
  onDiscard,
  onPrint,
  labels = sheetsLabels,
}: SheetsPrintDialogProps) {
  const [options, setOptions] = useState<PrintOptions>(defaultPrintOptions);
  useEffect(() => {
    if (open) onPrepare(options);
    else onDiscard();
    // Prepare on open and when the options change, not when the callbacks do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, options]);
  const orientations: { value: PrintOrientation; label: string }[] = [
    { value: "portrait", label: labels.printPortrait },
    { value: "landscape", label: labels.printLandscape },
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sheets-dialog-surface" data-testid="sheets-print-dialog">
        <DialogHeader>
          <DialogTitle>{labels.printTitle}</DialogTitle>
          <DialogDescription>{labels.printDescription}</DialogDescription>
          {rowCount > PRINT_WARN_ROWS ? (
            <div className="text-sm text-muted-foreground" role="alert" data-testid="print-warning">
              {labels.printLarge(rowCount.toLocaleString())}
            </div>
          ) : null}
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onPrint(options);
            onOpenChange(false);
          }}
        >
          <SettingsSelectRow
            label={labels.printPageSize}
            value={options.pageSize}
            options={PAGE_SIZES}
            onChange={(pageSize) => setOptions((o) => ({ ...o, pageSize }))}
          />
          <SettingsSelectRow
            label={labels.printOrientation}
            value={options.orientation}
            options={orientations}
            onChange={(orientation) => setOptions((o) => ({ ...o, orientation }))}
          />
          <SettingsSwitchRow
            label={labels.printFit}
            description={labels.printFitDescription}
            checked={options.fitToWidth}
            onChange={(fitToWidth) => setOptions((o) => ({ ...o, fitToWidth }))}
          />
          {hasHidden ? (
            <SettingsSwitchRow
              label={labels.printSkipHidden}
              description={labels.printSkipHiddenDescription}
              checked={options.skipHidden}
              onChange={(skipHidden) => setOptions((o) => ({ ...o, skipHidden }))}
            />
          ) : null}
          {hasFilter ? (
            <SettingsSwitchRow
              label={labels.printApplyFilter}
              description={labels.printApplyFilterDescription}
              checked={options.applyFilter}
              onChange={(applyFilter) => setOptions((o) => ({ ...o, applyFilter }))}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              label={labels.printCancel}
            />
            <Button type="submit" variant="primary" label={labels.printConfirm} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
