import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import {
  describePreset,
  FLAG_FIELDS,
  kindsForType,
  readRules,
  styleWithRule,
  styleWithoutRule,
  styleWithoutTail,
  type RuleLook,
} from "@/sheets-core/src/model/cond-format";
import type { ColumnPatch } from "@/sheets-core/src/model/ops";
import type { SheetColumn } from "@/sheets-core/src/model/view";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { FieldLabelRow } from "@/ui/field-label-row";
import { presetSayings } from "./sheets-cond-labels";
import { SheetsRuleDialog } from "./sheets-cond-rule-dialog";
import { SettingsGroup } from "./sheets-settings-fields";
import "./sheets-cond-format.css";

export type SheetsColumnRulesProps = {
  column: SheetColumn;
  onChange: (patch: ColumnPatch) => void;
  labels?: SheetsLabels;
};

/**
 * The column's conditional formatting rules (YCSV §3.3.1 style formulas), read from the
 * file: a rule a preset made says what it is, any other says "Custom formula" and shows
 * its text. Each can be removed; "Add rule…" opens the same dialog as the format bar.
 */
export function SheetsColumnRules({
  column,
  onChange,
  labels = sheetsLabels,
}: SheetsColumnRulesProps) {
  const [adding, setAdding] = useState(false);
  const style = column.rawStyle;
  const { rules, tails } = readRules(style, column.ref);
  const rows = [
    ...rules.map((rule) => ({
      key: rule.condition,
      name: rule.preset
        ? describePreset(rule.preset, presetSayings(labels))
        : `${labels.ruleCustom}: ${rule.condition}`,
      look: rule.look,
      remove: () => styleWithoutRule(style, column.ref, rule.condition),
    })),
    // A formula that is no chain of colours (one the file made) is listed whole.
    ...tails.map((tail) => ({
      key: `tail-${tail.field}`,
      name: `${labels.ruleCustom}: ${tail.text}`,
      look: {} as RuleLook,
      remove: () => styleWithoutTail(style, column.ref, tail.field),
    })),
  ];
  const marksOf = (look: RuleLook) =>
    FLAG_FIELDS.filter((mark) => look[mark])
      .map((mark) => labels[mark])
      .join(", ");

  return (
    <SettingsGroup label={labels.rulesSection}>
      {rows.map((row) => (
        <FieldLabelRow
          key={row.key}
          layout="inline"
          label={row.name}
          description={marksOf(row.look) || undefined}
        >
          <span className="sheets-rule-row">
            {row.look.fill ? (
              <span
                className="sheets-rule-chip"
                style={{ background: row.look.fill }}
                title={labels.fillColor}
                aria-hidden
              />
            ) : null}
            {row.look.color ? (
              <span
                className="sheets-rule-chip"
                data-target="color"
                style={{ color: row.look.color }}
                title={labels.textColor}
                aria-hidden
              >
                A
              </span>
            ) : null}
            <IconButton
              label={labels.ruleRemove(row.name)}
              icon={<X aria-hidden />}
              size="sm"
              variant="ghost"
              onClick={() => onChange({ rest: { style: row.remove() } })}
            />
          </span>
        </FieldLabelRow>
      ))}
      <div className="sheets-rule-add">
        <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
          {labels.rulesAdd}
        </Button>
      </div>
      <SheetsRuleDialog
        kind={adding ? (kindsForType(column.type)[0] ?? "empty") : undefined}
        kinds={kindsForType(column.type)}
        onClose={() => setAdding(false)}
        onApply={(rule) =>
          onChange({ rest: { style: styleWithRule(column.rawStyle, column.ref, rule) } })
        }
        labels={labels}
      />
    </SettingsGroup>
  );
}
