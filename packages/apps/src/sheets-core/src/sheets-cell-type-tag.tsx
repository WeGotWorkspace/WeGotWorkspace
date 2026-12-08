import { ChevronDown } from "lucide-react";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { Tag } from "@/tag/src/tag";
import { DetailFooterMenuTag } from "@/workspace-shell/src/detail-footer-menu-tag";
import { COLUMN_TYPE_LABELS, COLUMN_TYPES, sheetsLabels, type SheetsLabels } from "./sheets-labels";
import type { SheetsCommands, SheetsFormatState } from "./use-sheets-commands";

/**
 * Footer chips for the active cell: its type (own or the column's) with a menu to give the
 * cell a type of its own, and, for a cell that only holds the last value of a formula Sheets
 * cannot run, a warning chip whose menu shows the original formula.
 */
export function SheetsCellTypeTag({
  state,
  commands,
  readOnly = false,
  labels = sheetsLabels,
}: {
  state: SheetsFormatState;
  commands: SheetsCommands;
  readOnly?: boolean;
  labels?: SheetsLabels;
}) {
  if (!state.column) return null;
  const type = state.column.type ?? "string";
  const name = COLUMN_TYPE_LABELS[type];
  const label = state.ownType ? labels.cellTypeOwn(name) : name;
  const items: DropdownMenuEntry[] = [
    { type: "heading", id: "cell-type-heading", label: labels.cellTypeHeading },
    ...COLUMN_TYPES.map((value) => ({
      id: value,
      label: COLUMN_TYPE_LABELS[value],
      checked: value === type,
      disabled: readOnly,
      onClick: () => commands.setType(value),
    })),
    { type: "separator" as const, id: "cell-type-sep" },
    {
      id: "cell-type-column",
      label: labels.cellTypeFromColumn,
      checked: !state.ownType,
      disabled: readOnly || !state.ownType,
      onClick: commands.clearCellType,
    },
  ];
  const formula = state.sourceFormula;
  return (
    <>
      {formula !== undefined ? (
        <DropdownMenu
          align="end"
          items={[
            { type: "heading", id: "lost-heading", label: labels.lostFormulaHeading },
            {
              id: "lost-formula",
              label: formula,
              onClick: () => void navigator.clipboard?.writeText(formula),
            },
            { type: "heading", id: "lost-note", label: labels.lostFormulaNote },
          ]}
          trigger={
            <button
              type="button"
              className="detail-footer-menu-tag"
              data-testid="sheets-lost-formula"
              aria-label={labels.lostFormulaTag}
            >
              <Tag
                label={labels.lostFormulaTag}
                tone="warning"
                end={<ChevronDown aria-hidden className="size-3" />}
              />
            </button>
          }
        />
      ) : null}
      <DetailFooterMenuTag
        label={label}
        ariaLabel={labels.cellTypeMenu(label)}
        items={items}
        testId="sheets-cell-type"
      />
    </>
  );
}
