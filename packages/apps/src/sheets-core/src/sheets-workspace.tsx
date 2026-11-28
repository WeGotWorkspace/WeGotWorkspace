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
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import type { EngineMode } from "@/sheets-core/src/engine/host";
import { SheetGrid } from "@/sheets-core/src/grid/sheet-grid";
import { single, type Selection } from "@/sheets-core/src/grid/selection";
import type { TouchVariant } from "@/sheets-core/src/grid/touch";
import {
  addSheet,
  deleteSheet,
  moveSheet,
  renameSheet,
  setBookField,
  setFrozenRows,
  setSheetField,
  updateColumns,
} from "@/sheets-core/src/model/ops";
import { bookOf } from "@/sheets-core/src/model/workbook";
import { SheetsFormatBar } from "@/sheets-core/src/sheets-format-bar";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { SheetsSettingsPanel, type WorkbookMeta } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsSheetNav, type SheetsNavItem } from "@/sheets-core/src/sheets-sheet-nav";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import { useSheetsCommands } from "@/sheets-core/src/use-sheets-commands";
import "@/sheets-core/src/sheets-workspace.css";

type User = { id: string; name: string; color: string };

export type SheetsWorkspaceProps = {
  /** The workbook doc (spike 9 layout: `sheets`, `sheetOrder`, `book`). In-memory in stories; the collab session later. */
  doc: Y.Doc;
  /** Starts on this sheet (the first when unset or unknown). */
  initialSheetId?: string;
  /** Settings panel open at first render. Default open. */
  defaultSettingsOpen?: boolean;
  /** Where formulas are evaluated: this thread or a worker replica. */
  engine?: EngineMode;
  /** Collaborators (presence on stable ids). */
  awareness?: Awareness;
  user?: User;
  /** Spike 8: "cell" (roving focus on the gridcell) or "descendant" (one input + aria-activedescendant). */
  focusModel?: "descendant" | "cell";
  /** Spike 7: touch variant (decision 5 = "b", range handles). */
  touchVariant?: TouchVariant;
  /** Put focus in the grid on mount. */
  autoFocus?: boolean;
  onLogout?: () => void;
  labels?: SheetsLabels;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

/**
 * The Sheets app shell on the Docs layout: sheets in the left sidebar (where Docs has its
 * outline), the spike grid (selection, editing, fill, formula assist, clipboard, row and
 * column ops, touch, screen reader) in the main column under the Docs format pill, and the
 * YCSV frontmatter in the right panel (where Docs has review).
 */
export function SheetsWorkspace({
  doc,
  initialSheetId,
  defaultSettingsOpen = true,
  engine = "main",
  awareness,
  user,
  focusModel = "cell",
  touchVariant = "b",
  autoFocus = false,
  onLogout,
  labels = sheetsLabels,
}: SheetsWorkspaceProps) {
  const { book, values, undo, version } = useSheetsBook(doc, engine);
  const ids = book.sheetIds();
  const [active, setActive] = useState<{ id: string; sel?: Selection; focus?: boolean }>(() => ({
    id: initialSheetId && ids.includes(initialSheetId) ? initialSheetId : (ids[0] ?? ""),
  }));
  const activeId = ids.includes(active.id) ? active.id : (ids[0] ?? "");
  const view = book.view(activeId);
  const [selection, setSelection] = useState<Selection>(() => single({ r: 0, c: 0 }));
  const [status, setStatus] = useState({ count: 0, nums: 0, sum: 0 });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(defaultSettingsOpen);

  const selectSheet = useCallback((sheetId: string, sel?: Selection, focus?: boolean) => {
    setSelection(sel ?? single({ r: 0, c: 0 }));
    setActive({ id: sheetId, sel, focus });
  }, []);
  // An undo or redo step of another sheet switches to it and keeps the keyboard in the grid.
  const onStepElsewhere = useCallback(
    (sheetId: string, sel: Selection | undefined) => selectSheet(sheetId, sel, true),
    [selectSheet],
  );

  const navItems: SheetsNavItem[] = ids.map((id) => {
    const sheetView = book.view(id);
    return { id, name: sheetView?.name ?? id, tabColor: text(sheetView?.meta.get("tab_color")) };
  });
  const bookMap = bookOf(doc);
  const meta: WorkbookMeta = {
    title: text(bookMap.get("name")) ?? labels.untitled,
    description: text(bookMap.get("description")),
    author: text(bookMap.get("author")),
    locale: text(bookMap.get("locale")),
  };
  const { state, commands } = useSheetsCommands(doc, view!, selection, version);
  const number = useMemo(
    () => new Intl.NumberFormat(meta.locale, { maximumFractionDigits: 2 }),
    [meta.locale],
  );

  const session = mockWorkspaceSession;
  if (!view) return null;
  const rowCount = view.rowIds.length;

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
              sheets={navItems}
              activeSheetId={activeId}
              onSelect={(sheetId) => selectSheet(sheetId)}
              onAdd={() => selectSheet(addSheet(doc))}
              onRename={(sheetId, name) => setSheetField(doc, sheetId, "name", name)}
              onMove={(sheetId, toIndex) => {
                const others = ids.filter((id) => id !== sheetId);
                moveSheet(doc, sheetId, others[toIndex] ?? null);
              }}
              onDelete={(sheetId) => deleteSheet(doc, sheetId)}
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
              meta={meta}
              sheet={{
                name: view.name,
                ref: view.ref,
                frozenRows: state.frozenRows,
                rowCount,
                tabColor: text(view.meta.get("tab_color")),
              }}
              column={state.column}
              onChangeMeta={(patch) => {
                for (const [key, value] of Object.entries(patch))
                  setBookField(doc, key === "title" ? "name" : key, value);
              }}
              onChangeSheet={(patch) => {
                if (patch.name !== undefined) setSheetField(doc, activeId, "name", patch.name);
                if (patch.ref !== undefined) renameSheet(doc, activeId, patch.ref);
                if (patch.frozenRows !== undefined)
                  setFrozenRows({ doc, id: activeId }, patch.frozenRows);
                if ("tabColor" in patch) setSheetField(doc, activeId, "tab_color", patch.tabColor);
              }}
              onChangeColumn={(colId, patch) =>
                updateColumns({ doc, id: activeId }, [colId], patch)
              }
              onClose={() => setSettingsOpen(false)}
              labels={labels}
            />
          </div>
        }
        mainHeader={
          <ViewHeader
            title={meta.title}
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
              <SheetsFormatBar state={state} commands={commands} labels={labels} />
            </div>
            <div className="sheets-workspace__paper paper-sheet">
              <SheetGrid
                key={activeId}
                book={book}
                sheetId={activeId}
                values={values}
                undo={undo}
                onStepElsewhere={onStepElsewhere}
                initialSel={active.id === activeId ? active.sel : undefined}
                onSelectionChange={setSelection}
                onStatusChange={setStatus}
                showStatus={false}
                awareness={awareness}
                user={user}
                focusModel={focusModel}
                touchVariant={touchVariant}
                autoFocus={autoFocus || (active.id === activeId && active.focus === true)}
              />
            </div>
            <WorkspaceDetailFooter
              className="sheets-workspace__footer"
              tags={
                <>
                  <Tag label={labels.rowsTag(rowCount)} />
                  <Tag label={labels.columnsTag(view.columns.length)} />
                  {status.count > 1 ? (
                    <>
                      {status.nums > 0 ? (
                        <Tag label={labels.sumTag(number.format(status.sum))} />
                      ) : null}
                      {status.nums > 0 ? (
                        <Tag label={labels.averageTag(number.format(status.sum / status.nums))} />
                      ) : null}
                      <Tag label={labels.countTag(status.count)} />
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
