import { useEffect, useId, useState } from "react";
import { Button } from "@/button/src/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/ui/dialog";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { NO_AUTOFILL } from "@/ui/no-autofill";
import { SwatchColorPicker } from "@/ui/swatch-color-picker";
import type { RuleKind, RulePreset, RuleTarget } from "@/sheets-core/src/model/cond-format";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SHEETS_COLOR_COLUMNS, SHEETS_COLORS } from "./sheets-colors";
import { kindLabel } from "./sheets-cond-labels";
import { SettingsSelectRow } from "./sheets-settings-fields";
import "./sheets-cond-format.css";

export type SheetsRuleDraft = { preset: RulePreset; target: RuleTarget; color: string };

export type SheetsRuleDialogProps = {
  /** The condition to start on; undefined keeps the dialog closed. */
  kind: RuleKind | undefined;
  /** The conditions this column's type offers, in menu order. */
  kinds: readonly RuleKind[];
  onApply: (rule: SheetsRuleDraft) => void;
  onClose: () => void;
  labels?: SheetsLabels;
};

const NEEDS_VALUE = new Set<RuleKind>(["greater", "less", "equal", "contains"]);
const DEFAULT_COLOR = "#ffe599";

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
  onApply,
  onClose,
  labels = sheetsLabels,
}: SheetsRuleDialogProps) {
  const valueId = useId();
  const [kind, setKind] = useState<RuleKind>("negative");
  const [text, setText] = useState("");
  const [target, setTarget] = useState<RuleTarget>("fill");
  const [color, setColor] = useState(DEFAULT_COLOR);
  useEffect(() => {
    if (startKind) {
      setKind(startKind);
      setText("");
    }
  }, [startKind]);

  const needsValue = NEEDS_VALUE.has(kind);
  const preset = presetOf(kind, text);
  const showError = needsValue && text.trim() !== "" && !preset;
  const options = kinds.map((value) => ({ value, label: kindLabel(value, labels) }));
  const targets = [
    { value: "fill" as const, label: labels.ruleTargetFill },
    { value: "color" as const, label: labels.ruleTargetText },
  ];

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
            if (!preset) return;
            onApply({ preset, target, color });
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
          <SettingsSelectRow<RuleTarget>
            label={labels.ruleApplyTo}
            value={target}
            options={targets}
            onChange={setTarget}
          />
          <FieldLabelRow layout="inline" label={labels.ruleColour}>
            <SwatchColorPicker
              value={color}
              onChange={setColor}
              colorLabel={labels.ruleColour}
              swatches={SHEETS_COLORS}
              columns={SHEETS_COLOR_COLUMNS}
              align="end"
            >
              <Button
                type="button"
                variant="outline"
                aria-label={labels.ruleColour}
                icon={<span className="sheets-rule-chip" style={{ background: color }} />}
              />
            </SwatchColorPicker>
          </FieldLabelRow>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} label={labels.cancel} />
            <Button
              type="submit"
              variant="primary"
              disabled={!preset}
              label={labels.ruleAddConfirm}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
