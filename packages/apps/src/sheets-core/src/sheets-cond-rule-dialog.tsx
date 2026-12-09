import { useEffect, useId, useState } from "react";
import { Button } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { CollectionGhostButton } from "@/ui/collection-ghost-select";
import { ColorSwatchTrigger } from "@/ui/color-swatch-trigger";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import {
  FLAG_FIELDS,
  presetFromTyped,
  presetToTyped,
  type FlagField,
  type RuleKind,
  type RuleLook,
  type RulePreset,
} from "@/sheets-core/src/model/cond-format";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SHEETS_COLOR_COLUMNS, SHEETS_COLORS } from "./sheets-colors";
import { kindLabel } from "./sheets-cond-labels";
import { SettingsSelectRow } from "./sheets-settings-fields";
import "./sheets-cond-format.css";

export type SheetsRuleDraft = { preset: RulePreset; look: RuleLook };

export type SheetsRuleDialogProps = {
  /** The condition to start on; undefined keeps the dialog closed. */
  kind: RuleKind | undefined;
  /** The conditions this column's type offers, in menu order. */
  kinds: readonly RuleKind[];
  /** The column's type: a percent threshold is typed as shown (50) and stored as 0.5. */
  columnType?: string;
  /** Edit this rule instead of adding one (its condition, value and look fill the form). */
  initial?: SheetsRuleDraft;
  onApply: (rule: SheetsRuleDraft) => void;
  onClose: () => void;
  labels?: SheetsLabels;
};

const NEEDS_VALUE = new Set<RuleKind>(["greater", "less", "equal", "contains"]);

function presetOf(kind: RuleKind, text: string): RulePreset | undefined {
  if (!NEEDS_VALUE.has(kind)) return { kind } as RulePreset;
  const value = text.trim();
  if (value === "") return undefined;
  if (kind === "contains") return { kind, value };
  const n = Number(value.replace(",", "."));
  if (Number.isFinite(n)) return { kind: kind as "greater" | "less" | "equal", value: n };
  // "Equal to" also takes text; greater and less need a number.
  return kind === "equal" ? { kind, value } : undefined;
}

/**
 * "Conditional formatting…" from the format bar or the column settings: one condition, its
 * value, what it colours and the colour. A rule is added to the file as a style formula.
 */
export function SheetsRuleDialog({
  kind: startKind,
  kinds,
  initial,
  columnType,
  onApply,
  onClose,
  labels = sheetsLabels,
}: SheetsRuleDialogProps) {
  const valueId = useId();
  const [kind, setKind] = useState<RuleKind>("negative");
  const [text, setText] = useState("");
  const [fill, setFill] = useState("");
  const [color, setColor] = useState("");
  const [marks, setMarks] = useState<FlagField[]>([]);
  useEffect(() => {
    if (startKind) {
      setKind(startKind);
      const preset = initial && presetToTyped(initial.preset, columnType);
      setText(preset && "value" in preset ? String(preset.value) : "");
      setFill(initial?.look.fill ?? "");
      setColor(initial?.look.color ?? "");
      setMarks(FLAG_FIELDS.filter((mark) => initial?.look[mark]));
    }
    // Only when the dialog opens: `initial` is rebuilt on every render of the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startKind]);

  const needsValue = NEEDS_VALUE.has(kind);
  const typed = presetOf(kind, columnType === "percent" ? text.replace(/%\s*$/, "") : text);
  const preset = typed && presetFromTyped(typed, columnType);
  const showError = needsValue && text.trim() !== "" && !preset;
  const options = kinds.map((value) => ({ value, label: kindLabel(value, labels) }));
  const look: RuleLook = {
    ...(fill ? { fill } : null),
    ...(color ? { color } : null),
    ...Object.fromEntries(marks.map((mark) => [mark, true])),
  };
  const hasLook = Object.keys(look).length > 0;
  const markLabel = (mark: FlagField) => labels[mark];
  const summary = marks.length
    ? FLAG_FIELDS.filter((mark) => marks.includes(mark))
        .map(markLabel)
        .join(", ")
    : labels.ruleStyleNone;

  return (
    <Dialog open={startKind !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sheets-dialog-surface" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{labels.ruleDialogTitle}</DialogTitle>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!preset || !hasLook) return;
            onApply({ preset, look });
            onClose();
          }}
        >
          <SettingsSelectRow<RuleKind>
            label={labels.ruleCondition}
            value={kind}
            options={options}
            onChange={setKind}
          />
          {needsValue ? (
            <FieldLabelRow
              layout="inline"
              fill
              label={labels.ruleValue}
              description={
                showError ? (
                  <span className="sheets-field-error">{labels.ruleValueInvalid}</span>
                ) : undefined
              }
              htmlFor={valueId}
            >
              <Input
                id={valueId}
                {...NO_AUTOFILL}
                type="text"
                inputMode={kind === "contains" ? "text" : "decimal"}
                autoFocus
                value={text}
                aria-invalid={showError ? true : undefined}
                onChange={(event) => setText(event.target.value)}
              />
            </FieldLabelRow>
          ) : null}
          <ColorRow
            label={labels.textColor}
            value={color}
            onChange={setColor}
            clearLabel={labels.ruleStyleNone}
          />
          <ColorRow
            label={labels.fillColor}
            value={fill}
            onChange={setFill}
            clearLabel={labels.ruleStyleNone}
          />
          <FieldLabelRow layout="inline" label={labels.ruleTextStyle}>
            <DropdownMenu
              align="end"
              trigger={<CollectionGhostButton label={summary} aria-label={labels.ruleTextStyle} />}
              items={FLAG_FIELDS.map((mark) => ({
                id: `mark-${mark}`,
                label: markLabel(mark),
                checked: marks.includes(mark),
                // Several can be on: the menu stays open while ticking.
                keepOpen: true,
                onClick: () =>
                  setMarks((now) =>
                    now.includes(mark) ? now.filter((m) => m !== mark) : [...now, mark],
                  ),
              }))}
            />
          </FieldLabelRow>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} label={labels.cancel} />
            <Button
              type="submit"
              variant="primary"
              disabled={!preset || !hasLook}
              label={initial ? labels.save : labels.ruleAddConfirm}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A colour row: the suite's swatch picker behind its dot trigger; empty means no colour. */
function ColorRow({
  label,
  value,
  onChange,
  clearLabel,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  clearLabel: string;
}) {
  return (
    <FieldLabelRow layout="inline" label={label}>
      <SwatchColorPicker
        value={value}
        onChange={onChange}
        colorLabel={label}
        swatches={SHEETS_COLORS}
        columns={SHEETS_COLOR_COLUMNS}
        clear={{ label: clearLabel, onClear: () => onChange("") }}
        align="end"
      >
        <ColorSwatchTrigger color={value} label={label} aria-haspopup="dialog" />
      </SwatchColorPicker>
    </FieldLabelRow>
  );
}
