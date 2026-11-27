import { useCallback, useMemo, useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { IconButton } from "@/button/src/button";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { cn } from "@/lib/utils";
import { Tag } from "@/tag/src/tag";
import { TooltipProvider } from "@/ui/tooltip";
import { ViewHeader } from "@/view-header/src/view-header";
import {
  WorkspaceAppLayout,
  WorkspaceSidebarAccountFooter,
} from "@/workspace-shell/src/workspace-app-layout";
import { WorkspaceDetailFooter } from "@/workspace-shell/src/workspace-detail-footer";
import { FormulaBar } from "@/sheets-core/src/grid/formula-bar";
import { SheetGrid } from "@/sheets-core/src/grid/sheet-grid";
import { useCellEditor } from "@/sheets-core/src/grid/use-cell-editor";
import { useSheetSelection } from "@/sheets-core/src/grid/use-sheet-selection";
import { selectionStats } from "@/sheets-core/src/model/selection-stats";
import { useWorkbook, type SheetsWorkbookSource } from "@/sheets-core/src/model/workbook-source";
import type { CellPosition } from "@/sheets-core/src/model/workbook-types";
import { SheetsFormatBar } from "@/sheets-core/src/sheets-format-bar";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsSettingsPanel } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsSheetNav } from "@/sheets-core/src/sheets-sheet-nav";
import { useSheetsCommands } from "@/sheets-core/src/use-sheets-commands";
import "@/sheets-core/src/sheets-workspace.css";

export type SheetsWorkspaceProps = {
  /** The workbook to show and edit: the in-memory mock today, the collab model later. */
  source: SheetsWorkbookSource;
  /** Starts on this sheet (the first when unset or unknown). */
  initialSheetId?: string;
  /** Settings panel open at first render. Default open. */
  defaultSettingsOpen?: boolean;
  /** Formatting locale when the workbook sets none (default: the browser's). */
  locale?: string;
  onLogout?: () => void;
  labels?: SheetsLabels;
};

/**
 * The Sheets app shell on the Docs layout: sheets in the left sidebar (where Docs has its
 * outline), the grid in the main column under the Docs format pill and a formula bar,
 * and the YCSV frontmatter settings in the right panel (where Docs has review).
 */
export function SheetsWorkspace({
  source,
  initialSheetId,
  defaultSettingsOpen = true,
  locale,
  onLogout,
  labels = sheetsLabels,
}: SheetsWorkspaceProps) {
  const workbook = useWorkbook(source);
  const [chosenSheetId, setChosenSheetId] = useState(initialSheetId);
  const sheet = workbook.sheets.find((item) => item.id === chosenSheetId) ?? workbook.sheets[0]!;
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(defaultSettingsOpen);
  const [focusRequest, setFocusRequest] = useState(0);
  const formatLocale = workbook.meta.locale ?? locale;

  const selection = useSheetSelection(sheet.id, sheet.rows.length, sheet.columns.length);
  const onCommitCell = useCallback(
    (position: CellPosition, raw: string) =>
      source.setCell(sheet.id, position.row, position.col, raw),
    [sheet.id, source],
  );
  const editor = useCellEditor(onCommitCell);
  const { state, commands } = useSheetsCommands(source, sheet, selection);
  const returnToGrid = useCallback(() => setFocusRequest((count) => count + 1), []);

  const selectSheet = useCallback(
    (sheetId: string) => {
      editor.commit();
      setChosenSheetId(sheetId);
    },
    [editor],
  );

  const stats = useMemo(() => selectionStats(sheet, selection.range), [selection.range, sheet]);
  const number = useMemo(
    () => new Intl.NumberFormat(formatLocale, { maximumFractionDigits: 2 }),
    [formatLocale],
  );

  const session = mockWorkspaceSession;

  return (
    <TooltipProvider delayDuration={200}>
      <WorkspaceAppLayout
        className={cn("sheets-workspace", "min-h-screen")}
        sidebar={
          <AppSidebar
            open={sidebarOpen}
            onCloseMobile={() => setSidebarOpen(false)}
            appSwitchSubtitle={labels.appName}
            footer={
              <WorkspaceSidebarAccountFooter
                session={session}
                detailLine={session.user.username}
                onLogout={onLogout}
              />
            }
          >
            <SheetsSheetNav
              sheets={workbook.sheets}
              activeSheetId={sheet.id}
              onSelect={selectSheet}
              onAdd={() => selectSheet(source.addSheet())}
              onRename={(sheetId, name) => source.updateSheet(sheetId, { name })}
              onMove={(sheetId, toIndex) => source.moveSheet(sheetId, toIndex)}
              onDelete={(sheetId) => source.deleteSheet(sheetId)}
              labels={labels}
            />
          </AppSidebar>
        }
        panel={
          <div
            className="workspace-app-layout__panel sheets-workspace__settings"
            data-open={settingsOpen ? "true" : "false"}
            inert={!settingsOpen}
          >
            <SheetsSettingsPanel
              meta={workbook.meta}
              sheet={sheet}
              column={state.column}
              onChangeMeta={(patch) => source.updateMeta(patch)}
              onChangeSheet={(patch) => source.updateSheet(sheet.id, patch)}
              onChangeColumn={(colId, patch) => source.updateColumn(sheet.id, colId, patch)}
              onClose={() => setSettingsOpen(false)}
              labels={labels}
            />
          </div>
        }
        mainHeader={
          <ViewHeader
            title={workbook.meta.title}
            sidebarOpen={sidebarOpen}
            onToggleSidebar={() => setSidebarOpen((open) => !open)}
            actions={
              <IconButton
                label={labels.settingsToggle}
                icon={<SlidersHorizontal aria-hidden />}
                variant="outline"
                active={settingsOpen}
                aria-pressed={settingsOpen}
                onClick={() => setSettingsOpen((open) => !open)}
              />
            }
          />
        }
        main={
          <div className="sheets-workspace__editor">
            <div className="sheets-workspace__chrome">
              <SheetsFormatBar
                state={state}
                commands={commands}
                hasHeader={sheet.header}
                labels={labels}
              />
              <FormulaBar
                sheet={sheet}
                selection={selection}
                editor={editor}
                onReturnToGrid={returnToGrid}
                labels={labels}
              />
            </div>
            <div className="sheets-workspace__paper paper-sheet">
              <SheetGrid
                sheet={sheet}
                selection={selection}
                editor={editor}
                onClearRange={(range) => source.clearRange(sheet.id, range)}
                onToggleStyle={commands.toggleStyle}
                focusRequest={focusRequest}
                labels={labels}
                locale={formatLocale}
              />
            </div>
            <WorkspaceDetailFooter
              className="sheets-workspace__footer"
              tags={
                <>
                  <Tag label={labels.rowsTag(sheet.rows.length)} />
                  <Tag label={labels.columnsTag(sheet.columns.length)} />
                  {stats ? (
                    <>
                      <Tag label={labels.sumTag(number.format(stats.sum))} />
                      <Tag label={labels.averageTag(number.format(stats.average))} />
                      <Tag label={labels.countTag(stats.count)} />
                    </>
                  ) : null}
                </>
              }
            />
          </div>
        }
      />
    </TooltipProvider>
  );
}
