import { useEffect, useId, useState } from "react";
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
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectValue,
} from "@/ui/select";
import type { ColumnValidation } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

const ANY = "any";
const CUSTOM_NOW = "custom-now";
const CUSTOM_EDIT = "custom-edit";
const LIST = "list:";

/** Comma-separated text → values (trimmed, empty dropped, first of each duplicate kept). */
export function parseAllowedValues(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(",")) {
    const value = part.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export type SheetsAllowedValuesRowProps = {
  /** The column's `validate.list`: a list from Values & Lists by name, or values. */
  value: ColumnValidation["list"];
  /** Names of the lists in Values & Lists (lists and mappings: a mapping allows its keys). */
  lists: readonly string[];
  onChange: (list: ColumnValidation["list"] | undefined) => void;
  labels?: SheetsLabels;
};

/**
 * Allowed values (spec §3.3.2 `validate.list`): any value, one of the spreadsheet's lists,
 * or custom values typed in a dialog. Writes at once, as every settings row.
 */
export function SheetsAllowedValuesRow({
  value,
  lists,
  onChange,
  labels = sheetsLabels,
}: SheetsAllowedValuesRowProps) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const custom = Array.isArray(value) ? value.map(String) : null;
  const named = typeof value === "string" && value !== "" ? value : null;
  const selected = custom ? CUSTOM_NOW : named ? `${LIST}${named}` : ANY;
  // A list that was removed from Values & Lists still shows, so the select never lies.
  const listNames = named && !lists.includes(named) ? [...lists, named] : lists;

  return (
    <>
      <FieldLabelRow
        layout="inline"
        label={labels.allowedValues}
        description={named && !lists.includes(named) ? labels.allowedValuesMissing : undefined}
        htmlFor={id}
      >
        <Select
          value={selected}
          onValueChange={(next) => {
            if (next === CUSTOM_EDIT) setEditing(true);
            else if (next === ANY) onChange(undefined);
            else if (next.startsWith(LIST)) onChange(next.slice(LIST.length));
          }}
        >
          <CollectionGhostSelectTrigger
            id={id}
            data-testid="allowed-values"
            label={<SelectValue />}
          />
          <SelectContent align="end">
            <SelectItem value={ANY}>{labels.allowedValuesAny}</SelectItem>
            {listNames.length ? (
              <>
                <SelectSeparator />
                <SelectGroup>
                  <SelectLabel>{labels.allowedValuesLists}</SelectLabel>
                  {listNames.map((name) => (
                    <SelectItem key={name} value={`${LIST}${name}`}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </>
            ) : null}
            <SelectSeparator />
            {custom ? (
              <SelectItem value={CUSTOM_NOW}>{labels.allowedValuesCustomNow(custom)}</SelectItem>
            ) : null}
            <SelectItem value={CUSTOM_EDIT}>
              {custom ? labels.allowedValuesEditCustom : labels.allowedValuesCustom}
            </SelectItem>
          </SelectContent>
        </Select>
      </FieldLabelRow>
      <SheetsAllowedValuesDialog
        open={editing}
        values={custom ?? []}
        onClose={() => setEditing(false)}
        onApply={(values) => onChange(values.length ? values : undefined)}
        labels={labels}
      />
    </>
  );
}

/** "Custom…": the allowed values as one comma-separated line. */
export function SheetsAllowedValuesDialog({
  open,
  values,
  onClose,
  onApply,
  labels = sheetsLabels,
}: {
  open: boolean;
  values: readonly string[];
  onClose: () => void;
  onApply: (values: string[]) => void;
  labels?: SheetsLabels;
}) {
  const id = useId();
  const [text, setText] = useState("");
  useEffect(() => {
    if (open) setText(values.join(", "));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed the field once per open.
  }, [open]);
  const parsed = parseAllowedValues(text);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sheets-dialog-surface">
        <DialogHeader>
          <DialogTitle>{labels.allowedValuesDialogTitle}</DialogTitle>
          <DialogDescription>{labels.allowedValuesDialogDescription}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            onApply(parsed);
            onClose();
          }}
        >
          <FieldLabelRow
            layout="inline"
            fill
            label={labels.allowedValuesField}
            description={labels.allowedValuesCount(parsed.length)}
            htmlFor={id}
          >
            <Input
              id={id}
              {...NO_AUTOFILL}
              // Opened from the user's own "Custom…": the field takes focus.
              autoFocus
              value={text}
              placeholder={labels.allowedValuesPlaceholder}
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
            />
          </FieldLabelRow>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} label={labels.cancel} />
            <Button type="submit" variant="primary" label={labels.apply} />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
