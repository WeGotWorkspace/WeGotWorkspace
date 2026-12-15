import { ChevronDown } from "lucide-react";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { Tag } from "@/tag/src/tag";
import { COLUMN_TYPE_LABELS, sheetsLabels, type SheetsLabels } from "./sheets-labels";
import type { SheetsFormatState } from "./use-sheets-commands";

/**
 * Footer chips for the active cell: its type (read-only; types are set per column), and, for a
 * cell that only holds the last value of a formula Sheets cannot run, a warning chip whose
 * menu shows the original formula.
 */
export function SheetsCellTypeTag({
  state,
  labels = sheetsLabels,
}: {
  state: SheetsFormatState;
  labels?: SheetsLabels;
}) {
  if (!state.column) return null;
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
      <span data-testid="sheets-cell-type">
        <Tag label={COLUMN_TYPE_LABELS[state.cellType]} />
      </span>
    </>
  );
}
