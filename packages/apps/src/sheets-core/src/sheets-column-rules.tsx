import { useContext, useState, type ReactNode } from "react";
import { SheetsRuleNoticeContext } from "@/sheets-core/src/sheets-rule-notice";
import { EllipsisVertical } from "lucide-react";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { Button } from "@/button/src/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { IconButton } from "@/button/src/icon-button";
import {
  describePreset,
  FLAG_FIELDS,
  kindsForType,
  presetToTyped,
  readRules,
  styleWithMovedRule,
  styleWithReplacedRule,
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
import { SheetsRuleDialog, type SheetsRuleDraft } from "./sheets-cond-rule-dialog";
import { SettingsGroup } from "./sheets-settings-fields";
import "./sheets-cond-format.css";

/** The letter each text style shows on the row, drawn in that style. */
const MARKS = { bold: "B", italic: "I", underline: "U", strikethrough: "S" } as const;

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
/** One icon on a rule row (colour, text style): a tooltip with its name, the name for readers. */
function RuleChip({
  label,
  mark,
  style,
  children,
}: {
  label: string;
  mark?: string;
  style?: React.CSSProperties;
  children?: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="sheets-rule-chip"
          data-target={children ? "color" : undefined}
          data-mark={mark}
          style={style}
          role="img"
          aria-label={label}
          tabIndex={0}
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function SheetsColumnRules({
  column,
  onChange,
  labels = sheetsLabels,
}: SheetsColumnRulesProps) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<{ condition: string; draft: SheetsRuleDraft }>();
  const notify = useContext(SheetsRuleNoticeContext);
  const style = column.rawStyle;
  const { rules, tails } = readRules(style, column.ref);
  const rows = [
    ...rules.map((rule, index) => {
      const preset = rule.preset;
      return {
        key: rule.condition,
        name: preset
          ? describePreset(presetToTyped(preset, column.type), presetSayings(labels))
          : `${labels.ruleCustom}: ${rule.condition}`,
        look: rule.look,
        remove: () => styleWithoutRule(style, column.ref, rule.condition),
        // A custom formula has no editor: it is changed in the file.
        edit: preset
          ? () => setEditing({ condition: rule.condition, draft: { preset, look: rule.look } })
          : undefined,
        move: {
          up: index > 0,
          down: index < rules.length - 1,
          change: (by: -1 | 1) =>
            onChange({
              rest: { style: styleWithMovedRule(style, column.ref, rule.condition, by) },
            }),
        },
      };
    }),
    // A formula that is no chain of colours (one the file made) is listed whole.
    ...tails.map((tail) => ({
      key: `tail-${tail.field}`,
      name: `${labels.ruleCustom}: ${tail.text}`,
      look: {} as RuleLook,
      edit: undefined,
      move: undefined,
      remove: () => styleWithoutTail(style, column.ref, tail.field),
    })),
  ];

  return (
    <SettingsGroup label={labels.rulesSection}>
      {rows.map((row) => (
        <div
          key={row.key}
          className="sheets-rule-line"
          data-editable={row.edit ? "true" : undefined}
          onClick={(event) => {
            // The row opens the editor; its own buttons and menu do what they say.
            if ((event.target as HTMLElement).closest("button,[role=menu],[role=menuitem]")) return;
            row.edit?.();
          }}
        >
          <FieldLabelRow layout="inline" label={row.name}>
            <span className="sheets-rule-row">
              {row.look.fill ? (
                <RuleChip label={labels.fillColor} style={{ background: row.look.fill }} />
              ) : null}
              {row.look.color ? (
                <RuleChip label={labels.textColor} style={{ color: row.look.color }}>
                  A
                </RuleChip>
              ) : null}
              {FLAG_FIELDS.filter((mark) => row.look[mark]).map((mark) => (
                <RuleChip key={mark} label={labels[mark]} mark={mark}>
                  {MARKS[mark]}
                </RuleChip>
              ))}
              <DropdownMenu
                align="end"
                trigger={
                  <IconButton
                    label={labels.ruleActions}
                    icon={<EllipsisVertical aria-hidden />}
                    size="sm"
                    variant="ghost"
                    showTooltip
                  />
                }
                items={[
                  ...(row.edit
                    ? [{ id: "edit", label: labels.ruleEdit, onClick: () => row.edit?.() }]
                    : []),
                  ...(row.move
                    ? [
                        {
                          id: "up",
                          label: labels.ruleMoveUp,
                          disabled: !row.move.up,
                          onClick: () => row.move?.change(-1),
                        },
                        {
                          id: "down",
                          label: labels.ruleMoveDown,
                          disabled: !row.move.down,
                          onClick: () => row.move?.change(1),
                        },
                      ]
                    : []),
                  {
                    id: "delete",
                    label: labels.ruleDelete,
                    severity: "danger" as const,
                    onClick: () => {
                      onChange({ rest: { style: row.remove() } });
                      // After the edit, so Undo on the toast takes back exactly this step.
                      notify?.(labels.ruleDeleted);
                    },
                  },
                ]}
              />
            </span>
          </FieldLabelRow>
        </div>
      ))}
      <div className="sheets-rule-add">
        <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
          {labels.rulesAdd}
        </Button>
      </div>
      <SheetsRuleDialog
        kind={adding ? (kindsForType(column.type)[0] ?? "empty") : undefined}
        kinds={kindsForType(column.type)}
        columnType={column.type}
        onClose={() => setAdding(false)}
        onApply={(rule) =>
          onChange({ rest: { style: styleWithRule(column.rawStyle, column.ref, rule) } })
        }
        labels={labels}
      />
      <SheetsRuleDialog
        kind={editing?.draft.preset.kind}
        kinds={kindsForType(column.type)}
        columnType={column.type}
        initial={editing?.draft}
        onClose={() => setEditing(undefined)}
        onApply={(rule) =>
          editing &&
          onChange({
            rest: {
              style: styleWithReplacedRule(column.rawStyle, column.ref, editing.condition, rule),
            },
          })
        }
        labels={labels}
      />
    </SettingsGroup>
  );
}
