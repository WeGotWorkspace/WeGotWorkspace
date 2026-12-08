import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/button/src/button";
import { IconButton } from "@/button/src/icon-button";
import {
  describePreset,
  kindsForType,
  parseChain,
  styleWithRule,
  styleWithoutRule,
  type RuleTarget,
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

const TARGETS: RuleTarget[] = ["fill", "color"];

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
  const rows = TARGETS.flatMap((target) => {
    const formula = style?.[target];
    const chain = parseChain(typeof formula === "string" ? formula : undefined, column.ref);
    const rules = chain.rules.map((rule, index) => ({
      key: `${target}-${index}`,
      target,
      index,
      color: rule.color,
      name: rule.preset
        ? describePreset(rule.preset, presetSayings(labels))
        : `${labels.ruleCustom}: ${rule.condition}`,
    }));
    // A rest that is no chain of colours (a formula the file made) is listed whole.
    if (chain.tail)
      rules.push({
        key: `${target}-tail`,
        target,
        index: chain.rules.length,
        color: "",
        name: `${labels.ruleCustom}: ${chain.tail}`,
      });
    return rules;
  });

  const remove = (target: RuleTarget, index: number) =>
    onChange({ rest: { style: styleWithoutRule(style, column.ref, target, index) } });

  return (
    <SettingsGroup label={labels.rulesSection}>
      {rows.length === 0 ? (
        <p className="sheets-settings-group__empty">{labels.rulesNone}</p>
      ) : (
        rows.map((row) => (
          <FieldLabelRow
            key={row.key}
            layout="inline"
            label={row.name}
            description={row.target === "fill" ? labels.ruleTargetFill : labels.ruleTargetText}
          >
            <span className="sheets-rule-row">
              {row.color ? (
                <span
                  className="sheets-rule-chip"
                  data-target={row.target}
                  style={row.target === "fill" ? { background: row.color } : { color: row.color }}
                  aria-hidden
                >
                  {row.target === "color" ? "A" : null}
                </span>
              ) : null}
              <IconButton
                label={labels.ruleRemove(row.name)}
                icon={<X aria-hidden />}
                size="sm"
                variant="ghost"
                onClick={() => remove(row.target, row.index)}
              />
            </span>
          </FieldLabelRow>
        ))
      )}
      <div className="sheets-rule-row">
        <Button
          type="button"
          size="sm"
          variant="outline"
          label={labels.rulesAdd}
          onClick={() => setAdding(true)}
        />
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
