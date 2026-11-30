import { useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "@/button/src/button";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";

/** Separator of a delimited text file; a tab makes it a `.tsv`. */
export type TextDelimiter = "," | ";" | "\t";
export type DecimalMark = "." | ",";

export type DelimitedDownloadOptions = {
  delimiter: TextDelimiter;
  decimalMark: DecimalMark;
  /** A UTF-8 byte order mark, so Excel reads accents right. */
  bom: boolean;
};

export type DelimitedDownloadLabels = {
  title: string;
  description: string;
  delimiter: string;
  delimiterDescription: string;
  comma: string;
  semicolon: string;
  tab: string;
  decimalMark: string;
  decimalMarkDescription: string;
  point: string;
  decimalComma: string;
  encoding: string;
  encodingDescription: string;
  utf8: string;
  utf8Bom: string;
  cancel: string;
  download: string;
};

export const delimitedDownloadLabels: DelimitedDownloadLabels = {
  title: "Download as CSV or TSV",
  description: "Values only: a formula goes out as its result.",
  delimiter: "Separator",
  delimiterDescription: "Tab gives a .tsv file.",
  comma: "Comma (,)",
  semicolon: "Semicolon (;)",
  tab: "Tab (TSV)",
  decimalMark: "Decimal mark",
  decimalMarkDescription: "How numbers are written: 1.5 or 1,5.",
  point: "Point (1.5)",
  decimalComma: "Comma (1,5)",
  encoding: "Encoding",
  encodingDescription: "UTF-8 with BOM helps Excel open special characters correctly.",
  utf8: "UTF-8",
  utf8Bom: "UTF-8 with BOM",
  cancel: "Cancel",
  download: "Download",
};

/** The decimal mark of this browser's language: `,` in nl-NL, `.` in en-US. */
export function localeDecimalMark(locale?: string): DecimalMark {
  try {
    const part = new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === "decimal");
    return part?.value === "," ? "," : ".";
  } catch {
    return ".";
  }
}

/**
 * The separator a new download starts with: the file's own (a spreadsheet opened from a
 * `.csv`), else the locale's (`;` where the decimal mark is `,`, as Excel does).
 */
export function defaultDelimiter(fileDelimiter?: TextDelimiter, locale?: string): TextDelimiter {
  if (fileDelimiter) return fileDelimiter;
  return localeDecimalMark(locale) === "," ? ";" : ",";
}

/** A `,` decimal mark only where it cannot be mistaken for the separator. */
export const decimalMarkFor = (delimiter: TextDelimiter, locale?: string): DecimalMark =>
  delimiter === "," ? "." : localeDecimalMark(locale);

export type DelimitedDownloadDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The separator to start with (see {@link defaultDelimiter}). */
  initialDelimiter: TextDelimiter;
  /** Extra lines under the description, such as "only this sheet". */
  note?: ReactNode;
  onDownload: (options: DelimitedDownloadOptions) => void;
  labels?: DelimitedDownloadLabels;
  /** The app's dialog surface class. */
  surfaceClassName?: string;
};

/**
 * Download a table as delimited text (CSV / TSV): the separator, the decimal mark and
 * the encoding (UTF-8, with or without a byte order mark). A one-off action: Download and Cancel (dialog norm).
 */
export function DelimitedDownloadDialog({
  open,
  onOpenChange,
  initialDelimiter,
  note,
  onDownload,
  labels = delimitedDownloadLabels,
  surfaceClassName,
}: DelimitedDownloadDialogProps) {
  const ids = { delimiter: useId(), decimal: useId(), bom: useId() };
  const [delimiter, setDelimiter] = useState<TextDelimiter>(initialDelimiter);
  const [decimalMark, setDecimalMark] = useState<DecimalMark>(decimalMarkFor(initialDelimiter));
  const [bom, setBom] = useState(true);
  useEffect(() => {
    if (!open) return;
    setDelimiter(initialDelimiter);
    setDecimalMark(decimalMarkFor(initialDelimiter));
    setBom(true);
  }, [open, initialDelimiter]);

  const options: { value: TextDelimiter; key: string; label: string }[] = [
    { value: ",", key: "comma", label: labels.comma },
    { value: ";", key: "semicolon", label: labels.semicolon },
    { value: "\t", key: "tab", label: labels.tab },
  ];
  const keyOf = (value: TextDelimiter) => options.find((o) => o.value === value)?.key ?? "comma";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={surfaceClassName} data-testid="delimited-download-dialog">
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.description}</DialogDescription>
          {note ? <div className="text-sm text-muted-foreground">{note}</div> : null}
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onDownload({ delimiter, decimalMark, bom });
            onOpenChange(false);
          }}
        >
          <FieldLabelRow
            layout="inline"
            label={labels.delimiter}
            description={labels.delimiterDescription}
            htmlFor={ids.delimiter}
          >
            <Select
              value={keyOf(delimiter)}
              onValueChange={(key) => {
                const next = options.find((o) => o.key === key)?.value ?? ",";
                setDelimiter(next);
                // A comma separator wants a point; the others follow the language again.
                setDecimalMark(decimalMarkFor(next));
              }}
            >
              <CollectionGhostSelectTrigger
                id={ids.delimiter}
                data-testid="download-delimiter"
                label={<SelectValue />}
              />
              <SelectContent align="end">
                {options.map((o) => (
                  <SelectItem key={o.key} value={o.key}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldLabelRow>
          <FieldLabelRow
            layout="inline"
            label={labels.decimalMark}
            description={labels.decimalMarkDescription}
            htmlFor={ids.decimal}
          >
            <Select value={decimalMark} onValueChange={(v) => setDecimalMark(v as DecimalMark)}>
              <CollectionGhostSelectTrigger
                id={ids.decimal}
                data-testid="download-decimal-mark"
                label={<SelectValue />}
              />
              <SelectContent align="end">
                <SelectItem value=".">{labels.point}</SelectItem>
                <SelectItem value=",">{labels.decimalComma}</SelectItem>
              </SelectContent>
            </Select>
          </FieldLabelRow>
          <FieldLabelRow
            layout="inline"
            label={labels.encoding}
            description={labels.encodingDescription}
            htmlFor={ids.bom}
          >
            <Select
              value={bom ? "utf-8-bom" : "utf-8"}
              onValueChange={(v) => setBom(v === "utf-8-bom")}
            >
              <CollectionGhostSelectTrigger
                id={ids.bom}
                data-testid="download-encoding"
                label={<SelectValue />}
              />
              <SelectContent align="end">
                <SelectItem value="utf-8-bom">{labels.utf8Bom}</SelectItem>
                <SelectItem value="utf-8">{labels.utf8}</SelectItem>
              </SelectContent>
            </Select>
          </FieldLabelRow>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              label={labels.cancel}
            />
            <Button type="submit" variant="primary" label={labels.download} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
