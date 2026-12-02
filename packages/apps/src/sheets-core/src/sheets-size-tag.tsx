import { useState } from "react";
import type { DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { DetailFooterMenuTag } from "@/workspace-shell/src/detail-footer-menu-tag";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";

export const SIZE_STATS = ["rows", "columns"] as const;
export type SizeStat = (typeof SIZE_STATS)[number];

/** The choice is this device's, like other view preferences; it survives a reload. */
export const SHEETS_SIZE_KEY = "wgw.ui.sheets.size";

function readSize(): SizeStat {
  try {
    const raw = window.localStorage.getItem(SHEETS_SIZE_KEY);
    return (SIZE_STATS as readonly string[]).includes(raw ?? "") ? (raw as SizeStat) : "rows";
  } catch {
    return "rows";
  }
}

function writeSize(next: SizeStat) {
  try {
    window.localStorage.setItem(SHEETS_SIZE_KEY, next);
  } catch {
    // Private mode can reject the write; this tab keeps the choice.
  }
}

/**
 * One footer chip for the sheet's size: rows unless the person picked columns, with the
 * other in the menu (the Docs footer's count pattern).
 */
export function SheetsSizeTag({
  rows,
  columns,
  labels = sheetsLabels,
}: {
  rows: number;
  columns: number;
  labels?: SheetsLabels;
}) {
  const [chosen, setChosen] = useState<SizeStat>(readSize);
  const text: Record<SizeStat, string> = {
    rows: labels.rowsTag(rows),
    columns: labels.columnsTag(columns),
  };
  const items: DropdownMenuEntry[] = SIZE_STATS.map((stat) => ({
    id: stat,
    label: text[stat],
    checked: chosen === stat,
    onClick: () => {
      setChosen(stat);
      writeSize(stat);
    },
  }));
  return (
    <DetailFooterMenuTag
      label={text[chosen]}
      ariaLabel={labels.sizeMenu(text[chosen])}
      items={items}
      testId="sheets-size"
    />
  );
}
