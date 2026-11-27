import { useMemo, useState, type ReactNode } from "react";
import { TooltipProvider } from "@/ui/tooltip";
import { useCellEditor } from "@/sheets-core/src/grid/use-cell-editor";
import { useSheetSelection } from "@/sheets-core/src/grid/use-sheet-selection";
import { createMemoryWorkbookSource } from "@/sheets-core/src/model/memory-workbook-source";
import { createMockWorkbook } from "@/sheets-core/src/model/mock-workbook";
import { useWorkbook, type SheetsWorkbookSource } from "@/sheets-core/src/model/workbook-source";
import { useSheetsCommands } from "@/sheets-core/src/use-sheets-commands";
import "@/sheets-core/src/sheets-workspace.css";

/** Pane stories render inside the workspace scope so tokens and fonts match the app. */
export function SheetsStoryScope({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <TooltipProvider delayDuration={200}>
      <div className={`sheets-workspace ${className ?? ""}`}>{children}</div>
    </TooltipProvider>
  );
}

/** A fresh in-memory mock workbook per story render. */
export function useMockSource(rowCount = 3000): SheetsWorkbookSource {
  return useMemo(() => createMemoryWorkbookSource(createMockWorkbook(rowCount)), [rowCount]);
}

/** The state a pane needs from the workspace: sheet, selection, editor and commands. */
export function useMockSheetState(rowCount = 3000, sheetIndex = 0) {
  const source = useMockSource(rowCount);
  const workbook = useWorkbook(source);
  const sheet = workbook.sheets[sheetIndex] ?? workbook.sheets[0]!;
  const selection = useSheetSelection(sheet.id, sheet.rows.length, sheet.columns.length);
  const editor = useCellEditor((position, raw) =>
    source.setCell(sheet.id, position.row, position.col, raw),
  );
  const { state, commands } = useSheetsCommands(source, sheet, selection);
  const [focusRequest, setFocusRequest] = useState(0);
  return {
    source,
    workbook,
    sheet,
    selection,
    editor,
    state,
    commands,
    focusRequest,
    returnToGrid: () => setFocusRequest((count) => count + 1),
  };
}
