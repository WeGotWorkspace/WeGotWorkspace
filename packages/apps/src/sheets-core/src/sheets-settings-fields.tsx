import { useEffect, useId, useState, type ReactNode } from "react";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";
import { cn } from "@/lib/utils";

/*
 * Rows of the Sheets settings pane, on the dialog norm: an inline `FieldLabelRow`
 * (caption + quiet description | control). Settings autosave: a toggle or dropdown writes
 * at once, a typed value on Enter or when the field loses focus (one write per edit,
 * not per keystroke, so a ref rename is one gesture).
 */

type RowBase = { label: string; description?: ReactNode; disabled?: boolean };

export function SettingsTextRow({
  label,
  description,
  value,
  onCommit,
  placeholder,
  type = "text",
  disabled,
  readOnly,
  prefix,
}: RowBase & {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  type?: "text" | "number";
  /** Read-only but full ink (a value you can copy, not a switched-off control). */
  readOnly?: boolean;
  /** A quiet mark inside the field before the value (`#` before a ref). */
  prefix?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <FieldLabelRow layout="inline" fill label={label} description={description} htmlFor={id}>
      <span
        className={cn(
          "sheets-settings-field",
          prefix && "has-prefix",
          type === "number" && "is-number",
        )}
        data-prefix={prefix}
      >
        <Input
          id={id}
          readOnly={readOnly}
          type={type}
          inputMode={type === "number" ? "decimal" : undefined}
          value={draft}
          placeholder={placeholder}
          disabled={disabled}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            if (event.key === "Escape") setDraft(value);
          }}
        />
      </span>
    </FieldLabelRow>
  );
}

export function SettingsSwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: RowBase & { checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <FieldLabelRow layout="inline" label={label} description={description} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} size="md" />
    </FieldLabelRow>
  );
}

export function SettingsSelectRow<T extends string>({
  label,
  description,
  value,
  options,
  onChange,
  disabled,
}: RowBase & {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <FieldLabelRow layout="inline" label={label} description={description} htmlFor={id}>
      <Select value={value} onValueChange={(next) => onChange(next as T)} disabled={disabled}>
        <CollectionGhostSelectTrigger id={id} label={<SelectValue />} />
        <SelectContent align="end">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldLabelRow>
  );
}

/**
 * A group of rows under a small quiet caption (the sidebar-section title look), split from
 * the group above by a hairline across the pane.
 */
export function SettingsGroup({ label, children }: { label?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="sheets-settings-group" aria-labelledby={label ? id : undefined}>
      {label ? (
        <h3 id={id} className="field-label-row__label sheets-settings-group__title">
          {label}
        </h3>
      ) : null}
      {children}
    </section>
  );
}

/** `""` → undefined, else a finite number (or undefined when it is not one). */
export function parseOptionalNumber(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) ? value : undefined;
}
