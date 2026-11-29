import { isSidebarOverlayViewport } from "@/workspace-shell/src/sidebar-breakpoint";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  EllipsisVertical,
  FileDown,
  FileSpreadsheet,
  Keyboard,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  SlidersHorizontal,
  SquareArrowOutUpRight,
} from "lucide-react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { saveBlob } from "@/lib/files/save-blob";
import { xlsxInWorker } from "@/sheets-core/src/interop/client";
import { sheetToCsv } from "@/sheets-core/src/interop/export";
import {
  DelimitedDownloadDialog,
  defaultDelimiter,
  type DelimitedDownloadOptions,
} from "@/dialogs/src/delimited-download-dialog";
import { csvDialectOf } from "@/sheets-core/src/model/file";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { useAppToast } from "@/hooks/use-app-toast";
import { NoticeBar, type Notice } from "@/notice-bar/src/notice-bar";

/** Spec decision 11: v1 is built for ~250k cells; it warns from ~150k. */
const SIZE_WARN_CELLS = 150_000;
const SIZE_LIMIT_CELLS = 250_000;
import { FormatBarIconButton } from "@/format-bar/src/format-bar";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { Button, IconButton } from "@/button/src/button";
import { RenameFileDialog } from "@/dialogs/src/rename-file-dialog";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { cn } from "@/lib/utils";
import { Tag } from "@/tag/src/tag";
import { SheetsAggregateTag } from "@/sheets-core/src/sheets-aggregate-tag";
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
import { SheetGrid, type SelectionStatus } from "@/sheets-core/src/grid/sheet-grid";
import { single, type Selection } from "@/sheets-core/src/grid/selection";
import type { TouchVariant } from "@/sheets-core/src/grid/touch";
import {
  addSheet,
  deleteSheet,
  moveSheet,
  renameSheet,
  setBookField,
  setSheetField,
  updateColumns,
  setSheetDefs,
  renameColumn,
} from "@/sheets-core/src/model/ops";
import { bookOf } from "@/sheets-core/src/model/workbook";
import { defUsage } from "@/sheets-core/src/model/def-usage";
import { SheetsFormatBar } from "@/sheets-core/src/sheets-format-bar";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { sheetRefProblem } from "@/sheets-core/src/model/sheet-ref";
import { SheetsNewSheetDialog } from "@/sheets-core/src/sheets-new-sheet-dialog";
import { setBookDefsRenaming } from "@/sheets-core/src/model/def-rename";
import { SheetsNamedValuesPage } from "@/sheets-core/src/sheets-named-values";
import { SheetsSettingsPanel } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsSheetDialog, type SheetSettingsPatch } from "@/sheets-core/src/sheets-sheet-dialog";
import { SheetsSheetNav, type SheetsNavItem } from "@/sheets-core/src/sheets-sheet-nav";
import { isShortcutsHelpKey, matchFormatShortcut } from "@/sheets-core/src/sheets-shortcuts";
import { SheetsShortcutsDialog } from "@/sheets-core/src/sheets-shortcuts-dialog";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import { useSheetsCommands } from "@/sheets-core/src/use-sheets-commands";
import { useSheetsCsvGuard } from "@/sheets-core/src/use-sheets-csv-guard";
import { SheetsSourcePane } from "@/sheets-core/src/sheets-source-pane";
import { SourceSwitch } from "@/ui/source-switch";
import { anchorAt, cellLabel } from "@/sheets-core/src/comments/cell-comments";
import { SheetsCommentsPanel } from "@/sheets-core/src/comments/sheets-comments-panel";
import {
  cellKey,
  commentMarkerCss,
  useSheetsCommentCells,
} from "@/sheets-core/src/comments/use-sheets-comment-cells";
import type { SheetsComments } from "@/sheets-core/src/comments/use-sheets-comments";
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
  /** The signed-in person (sidebar footer). Default: the mock session (stories). */
  session?: WorkspaceSession;
  /**
   * The spreadsheet's file name in the header. When set, renaming is the host's
   * (`onRename`, a Drive rename); unset, the header shows the YCSV `name` (stories).
   */
  title?: string;
  onRename?: () => void;
  /** Header, before the actions: who else is here (the collab presence chrome). */
  headerLeading?: ReactNode;
  /** Opens the Drive share dialog for this file; Share shows only when set (Docs' rights). */
  onShare?: () => void;
  /** Footer: extra tags (saved / syncing) and the status at the end. */
  footerTags?: ReactNode;
  footerEnd?: ReactNode;
  /** Above the grid: notices (sync failed, plain CSV). */
  notice?: ReactNode;
  /**
   * A `.csv` file (YCSV §2.4): the first YCSV-only change asks first; "Save as
   * spreadsheet" hands over the `.ycsv` text for a new file. Unset: no guard.
   */
  onSaveAsYcsv?: (ycsvText: string) => void;
  /** The way back to Sheets home, the sidebar's first row (as Docs). Unset: no row (stories, guests). */
  onBackToHome?: () => void;
  /** Comments on cells (the collab session's threads). Unset: no comments (stories, guests). */
  comments?: SheetsComments;
  /**
   * View or comment rights (the file's share): read, select, copy and comment, no writes.
   * The format bar keeps only the comment button; sheets, settings and source are locked.
   */
  readOnly?: boolean;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

/**
 * The Sheets app shell on the Docs layout: sheets in the left sidebar (where Docs has its
 * outline), the spike grid (selection, editing, fill, formula assist, clipboard, row and
 * column ops, touch, screen reader) in the main column under the Docs format pill, and the
 * YCSV frontmatter in the right panel (where Docs has review).
 */
/** md+ (as Docs): the format pill floats over the grid's top band, which is this tall. */
const plainDefs = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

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
  session = mockWorkspaceSession,
  title: fileTitle,
  onRename,
  headerLeading,
  onShare,
  footerTags,
  footerEnd,
  notice,
  onSaveAsYcsv,
  onBackToHome,
  comments,
  readOnly = false,
}: SheetsWorkspaceProps) {
  const { book, values, undo, version } = useSheetsBook(doc, engine);
  const csvGuard = useSheetsCsvGuard({ doc, undo, onSaveAsYcsv, labels });
  const [viewSource, setViewSource] = useState(false);
  const ids = book.sheetIds();
  const [active, setActive] = useState<{ id: string; sel?: Selection; focus?: boolean }>(() => ({
    id: initialSheetId && ids.includes(initialSheetId) ? initialSheetId : (ids[0] ?? ""),
  }));
  const activeId = ids.includes(active.id) ? active.id : (ids[0] ?? "");
  const view = book.view(activeId);
  const [selection, setSelection] = useState<Selection>(() => single({ r: 0, c: 0 }));
  const [status, setStatus] = useState<SelectionStatus>({
    count: 0,
    nums: 0,
    sum: 0,
    min: 0,
    max: 0,
  });
  // Closed on a phone, as in Docs: there the sidebar is a drawer over the grid.
  const [sidebarOpen, setSidebarOpen] = useState(() => !isSidebarOverlayViewport());
  const [settingsOpenState, setSettingsOpenState] = useState(defaultSettingsOpen);
  // Column settings write the file: not for view or comment rights.
  const settingsOpen = settingsOpenState && !readOnly;
  // One right panel at a time: column settings or comments.
  const [commentsOpen, setCommentsOpenState] = useState(false);
  const setSettingsOpen = useCallback((next: boolean | ((open: boolean) => boolean)) => {
    setSettingsOpenState((open) => {
      const value = typeof next === "function" ? next(open) : next;
      if (value) setCommentsOpenState(false);
      return value;
    });
  }, []);
  const setCommentsOpen = useCallback((value: boolean) => {
    setCommentsOpenState(value);
    if (value) setSettingsOpenState(false);
  }, []);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  /** Bumped to move the grid to a cell on the sheet it already shows (a comment card click). */
  const [jump, setJump] = useState(0);
  /** The main area shows the grid, or the definitions page (from the sidebar). */
  const [page, setPage] = useState<"sheet" | "names">("sheet");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const editorRef = useRef<HTMLDivElement>(null);
  const focusBeforeShortcuts = useRef<HTMLElement | null>(null);
  const openShortcuts = useCallback(() => {
    focusBeforeShortcuts.current = document.activeElement as HTMLElement | null;
    setShortcutsOpen(true);
  }, []);
  const returnFromShortcuts = useCallback(() => {
    const before = focusBeforeShortcuts.current;
    focusBeforeShortcuts.current = null;
    if (before?.isConnected && before !== document.body) {
      before.focus();
      return;
    }
    // The cell that had focus was re-rendered: the grid's tab stop takes the keyboard.
    editorRef.current?.querySelector<HTMLElement>('.sx-root [tabindex="0"]')?.focus();
  }, []);

  // ⌘/ (Ctrl+/) opens the shortcuts list from anywhere in the app.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isShortcutsHelpKey(event)) return;
      event.preventDefault();
      openShortcuts();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openShortcuts]);

  const commentCells = useSheetsCommentCells(doc, book, version, comments);
  const draftId = commentCells.draft?.id ?? null;
  // A new comment's card is the active one.
  useEffect(() => {
    if (draftId) setActiveThreadId(draftId);
  }, [draftId]);
  // Stepping onto a commented cell lights its card.
  const activeCellThread = commentCells.openAt.get(
    cellKey(activeId, selection.active.r, selection.active.c),
  );
  useEffect(() => {
    if (activeCellThread) setActiveThreadId(activeCellThread);
  }, [activeCellThread]);

  const selectSheet = useCallback((sheetId: string, sel?: Selection, focus?: boolean) => {
    setPage("sheet");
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
    return { id, name: sheetView?.name ?? id };
  });
  // The workbook's `name` is the document name (header + file name, renamed like a Doc).
  const title = fileTitle ?? text(bookOf(doc).get("name")) ?? labels.untitled;
  const { state, commands } = useSheetsCommands(doc, view!, selection, version);
  // Counts for the Definitions page ("38 cells"): only while it is open, again on each edit.
  const defsUsage = useMemo(
    () => (page === "names" ? defUsage(doc) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` changes on each doc edit.
    [doc, page, version],
  );
  // Number and date formatting follow the browser; a suite-wide locale setting comes later.
  const number = useMemo(() => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }), []);

  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const submitRename = () => {
    const next = renameDraft?.trim();
    if (next) setBookField(doc, "name", next);
    setRenameDraft(null);
  };

  const [editingSheetId, setEditingSheetId] = useState<string | null>(null);
  const [newSheetOpen, setNewSheetOpen] = useState(false);
  const editingView = editingSheetId ? book.view(editingSheetId) : undefined;
  const refsExcept = (sheetId?: string) =>
    ids.filter((id) => id !== sheetId).map((id) => book.view(id)?.ref ?? "");
  const changeSheet = (sheetId: string, patch: SheetSettingsPatch) => {
    if (patch.name !== undefined) setSheetField(doc, sheetId, "name", patch.name);
    // A ref another sheet already has (any case) is refused (YCSV §3.2).
    if (patch.ref !== undefined && !sheetRefProblem(patch.ref, refsExcept(sheetId)))
      renameSheet(doc, sheetId, patch.ref);
  };

  // Format chords the grid doesn't know (⌘B, ⌘I, ⌘⇧L/E/R, ⌘⇧1/4/5), also while editing a cell.
  const activeCellLabel = cellLabel(book, activeId, selection.active.r, selection.active.c);
  const startComment = () => {
    if (!comments?.canComment) return;
    const anchor = anchorAt(book, activeId, selection.active.r, selection.active.c);
    if (!anchor) return;
    // One comment per cell: a cell that has one opens its card.
    if (activeCellThread) setActiveThreadId(activeCellThread);
    else comments.startDraft(anchor, activeCellLabel);
    setCommentsOpen(true);
  };
  // Spec §2 / decision 11: v1 saves the whole state, so big books warn before they stop saving.
  const cells = useMemo(
    () =>
      ids.reduce((sum, id) => {
        const sheetView = book.view(id);
        return sum + (sheetView ? sheetView.rowIds.length * sheetView.colIds.length : 0);
      }, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` changes on each doc edit.
    [book, version],
  );
  const sizeNotice: Notice | null =
    cells >= SIZE_WARN_CELLS
      ? {
          id: "sheets:size",
          tone: cells >= SIZE_LIMIT_CELLS ? "error" : "info",
          title:
            cells >= SIZE_LIMIT_CELLS
              ? labels.sizeOverLimit(cells.toLocaleString())
              : labels.sizeLarge(cells.toLocaleString()),
        }
      : null;

  // Key actions (delete, clear, paste, fill, a sheet deleted) as a toast with Undo. Undo
  // takes back that step only: after another edit the toast's Undo does nothing.
  const toast = useAppToast();
  const showAction = (message: string) => {
    const step = undo.undoStack[undo.undoStack.length - 1];
    toast.show(message, {
      canUndo: step !== undefined,
      onUndo: () => {
        if (undo.undoStack[undo.undoStack.length - 1] === step) undo.undo();
      },
    });
  };
  const deleteSheetWithUndo = (sheetId: string) => {
    const name = book.view(sheetId)?.name ?? "";
    const before = undo.undoStack.length;
    deleteSheet(doc, sheetId);
    if (undo.undoStack.length > before) showAction(labels.sheetDeleted(name));
  };

  // Lists and mappings in Values & Lists: what a column's Allowed values can point at.
  const bookDefsNow = bookOf(doc).get("defs");
  const listNames =
    bookDefsNow && typeof bookDefsNow === "object"
      ? Object.entries(bookDefsNow as Record<string, unknown>)
          .filter(([, value]) => value !== null && typeof value === "object")
          .map(([name]) => name)
      : [];

  // Downloads (#2444): the whole workbook as Excel, the open sheet as CSV.
  const baseName = (fileTitle ?? title).replace(/\.[^.]+$/, "").trim() || labels.untitled;
  const downloadXlsx = () => {
    toast.show(labels.exportingXlsx);
    void xlsxInWorker(doc)
      .then((bytes) =>
        saveBlob(
          new Blob([bytes as BlobPart], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
          `${baseName}.xlsx`,
        ),
      )
      .catch(() => toast.showError(labels.exportFailed));
  };
  // CSV / TSV download (one sheet): a dialog picks the separator, decimal mark and BOM.
  const [csvOpen, setCsvOpen] = useState(false);
  const downloadCsv = (options: DelimitedDownloadOptions) => {
    if (!activeId) return;
    const text = sheetToCsv(
      doc,
      activeId,
      (sheetId, ref, rowId) => values.formulaValue(sheetId, ref, rowId),
      options,
    );
    const sheetName = book.view(activeId)?.name ?? "";
    const suffix = ids.length > 1 && sheetName ? ` - ${sheetName}` : "";
    const tsv = options.delimiter === "\t";
    saveBlob(
      new Blob([text], {
        type: tsv ? "text/tab-separated-values;charset=utf-8" : "text/csv;charset=utf-8",
      }),
      `${baseName}${suffix}.${tsv ? "tsv" : "csv"}`,
    );
  };

  // Less used header actions sit behind ⋮; the column settings only for a sheet page.
  const moreItems: DropdownMenuEntry[] = [
    {
      id: "download-xlsx",
      label: labels.downloadXlsx,
      icon: <FileSpreadsheet aria-hidden />,
      onClick: downloadXlsx,
    },
    {
      id: "download-csv",
      label: labels.downloadCsv,
      icon: <FileDown aria-hidden />,
      disabled: page !== "sheet",
      onClick: () => setCsvOpen(true),
    },
    { type: "separator", id: "download-sep" },
    {
      id: "shortcuts",
      label: labels.shortcutsToggle,
      icon: <Keyboard aria-hidden />,
      onClick: openShortcuts,
    },
    ...(page === "sheet" && !readOnly
      ? [
          {
            id: "column-settings",
            label: labels.settingsTitle,
            icon: <SlidersHorizontal aria-hidden />,
            checked: settingsOpen,
            onClick: () => setSettingsOpen((open) => !open),
          },
        ]
      : []),
  ];
  const selectThread = (threadId: string) => {
    setActiveThreadId(threadId);
    const cell = commentCells.placed.get(threadId);
    if (!cell) return;
    selectSheet(cell.sheetId, single({ r: cell.r, c: cell.c }));
    setJump((count) => count + 1);
  };

  const onEditorKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).dataset?.testid === "namebox") return;
    // ⌘⌥M / Ctrl+Alt+M: comment on the active cell (as Docs and other spreadsheets).
    if (
      comments?.canComment &&
      event.code === "KeyM" &&
      event.altKey &&
      (event.metaKey || event.ctrlKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      startComment();
      return;
    }
    const run = matchFormatShortcut(event, commands);
    if (!run) return;
    event.preventDefault();
    event.stopPropagation();
    run();
  };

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
            {onBackToHome ? (
              <SidebarSection
                items={[
                  {
                    label: labels.backToHome,
                    icon: <ArrowLeft className="size-4" aria-hidden />,
                    onClick: onBackToHome,
                    className: "sheets-workspace__back",
                  },
                ]}
              />
            ) : null}
            <SheetsSheetNav
              sheets={navItems}
              activeSheetId={activeId}
              onSelect={(sheetId) => selectSheet(sheetId)}
              onAdd={() => setNewSheetOpen(true)}
              onEdit={setEditingSheetId}
              onMove={(sheetId, toIndex) => {
                const others = ids.filter((id) => id !== sheetId);
                moveSheet(doc, sheetId, others[toIndex] ?? null);
              }}
              onDelete={deleteSheetWithUndo}
              readOnly={readOnly}
              namedValuesOpen={page === "names"}
              onOpenNamedValues={() => setPage("names")}
              labels={labels}
            />
          </AppSidebar>
        }
        panel={
          <>
            {comments ? (
              <div
                className="workspace-app-layout__panel docs-workspace__review-panel sheets-workspace__comments"
                data-open={commentsOpen ? "true" : "false"}
                inert={!commentsOpen}
              >
                <SheetsCommentsPanel
                  comments={comments}
                  threads={commentCells.threads}
                  draft={commentCells.draft}
                  activeThreadId={activeThreadId}
                  onSelectThread={selectThread}
                  onClose={() => setCommentsOpen(false)}
                  labels={labels}
                />
              </div>
            ) : null}
            <div
              className="workspace-app-layout__panel sheets-workspace__settings"
              data-open={settingsOpen && page === "sheet" ? "true" : "false"}
              inert={!settingsOpen || page !== "sheet"}
            >
              <SheetsSettingsPanel
                column={state.column}
                onChangeColumn={(colId, patch) =>
                  updateColumns({ doc, id: activeId }, [colId], patch)
                }
                columnRefs={view?.columns.map((col) => col.ref) ?? []}
                onRenameColumn={(colId, ref) => renameColumn({ doc, id: activeId }, colId, ref)}
                onClose={() => setSettingsOpen(false)}
                lists={listNames}
                labels={labels}
              />
            </div>
          </>
        }
        mainHeader={
          <ViewHeader
            title={title}
            sidebarOpen={sidebarOpen}
            onToggleSidebar={() => setSidebarOpen((open) => !open)}
            // Rename sits on the name it changes, as in Docs.
            titleSuffix={
              readOnly ? undefined : (
                <IconButton
                  label={labels.renameSpreadsheet}
                  icon={<Pencil />}
                  size="sm"
                  variant="outline"
                  className="sheets-workspace__rename"
                  onClick={onRename ?? (() => setRenameDraft(title))}
                />
              )
            }
            actions={
              <>
                {headerLeading}
                {onShare ? (
                  <Button
                    label={labels.share}
                    icon={<SquareArrowOutUpRight aria-hidden />}
                    size="md"
                    variant="outline"
                    className="sheets-workspace__share"
                    onClick={onShare}
                  />
                ) : null}
                <DropdownMenu
                  align="end"
                  trigger={
                    <IconButton
                      label={labels.moreActions}
                      icon={<EllipsisVertical aria-hidden />}
                      variant="outline"
                      className="sheets-workspace__more"
                    />
                  }
                  items={moreItems}
                />
                {/* Last, at the far right, next to the panel it opens (as in Docs). */}
                {comments ? (
                  <IconButton
                    label={commentsOpen ? labels.commentsToggleHide : labels.commentsToggleShow}
                    icon={<MessageSquare aria-hidden />}
                    variant="outline"
                    active={commentsOpen}
                    aria-pressed={commentsOpen}
                    className="sheets-workspace__comments-toggle docs-workspace__review-toggle"
                    data-count={commentCells.openCount > 0 ? commentCells.openCount : undefined}
                    onClick={() => setCommentsOpen(!commentsOpen)}
                  />
                ) : null}
              </>
            }
          />
        }
        main={
          page === "names" ? (
            // View rights: every field and button of the page is disabled at once.
            <fieldset disabled={readOnly} className="contents">
              <SheetsNamedValuesPage
                bookDefs={plainDefs(bookOf(doc).get("defs"))}
                usage={defsUsage}
                sheets={ids.map((id) => {
                  const sheetView = book.view(id);
                  return {
                    id,
                    name: sheetView?.name ?? id,
                    defs: plainDefs(sheetView?.meta.get("defs")),
                    columnRefs: sheetView?.columns.map((column) => column.ref) ?? [],
                  };
                })}
                onChangeBook={(defs, rename) => setBookDefsRenaming(doc, defs, rename)}
                onChangeSheet={(sheetId, defs) => setSheetDefs({ doc, id: sheetId }, defs)}
                labels={labels}
              />
            </fieldset>
          ) : (
            <div
              ref={editorRef}
              className="sheets-workspace__editor"
              onKeyDownCapture={onEditorKeyDown}
            >
              {notice}
              <NoticeBar label={labels.sizeNoticeRegion} notices={[sizeNotice]} />
              <div className={cn("sheets-workspace__body", viewSource && "is-source")}>
                {viewSource ? (
                  <SheetsSourcePane
                    doc={doc}
                    version={version}
                    awareness={awareness}
                    readOnly={readOnly}
                    labels={labels}
                  />
                ) : null}
                <div className="sheets-workspace__visual">
                  <div className="sheets-workspace__chrome">
                    <SheetsFormatBar
                      state={state}
                      commands={commands}
                      labels={labels}
                      readOnly={readOnly}
                      comment={
                        comments ? (
                          <FormatBarIconButton
                            size="lg"
                            label={
                              comments.canComment
                                ? labels.commentOnCell(activeCellLabel)
                                : labels.commentReadOnly
                            }
                            icon={<MessageSquarePlus aria-hidden />}
                            disabled={!comments.canComment}
                            onClick={startComment}
                          />
                        ) : null
                      }
                    />
                  </div>
                  <div className="sheets-workspace__paper">
                    {comments ? <style>{commentMarkerCss(commentCells, activeId)}</style> : null}
                    <SheetGrid
                      key={`${activeId}:${jump}`}
                      book={book}
                      sheetId={activeId}
                      values={values}
                      undo={undo}
                      readOnly={readOnly}
                      onAction={showAction}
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
                </div>
              </div>
              <WorkspaceDetailFooter
                className="sheets-workspace__footer"
                start={
                  <SourceSwitch
                    checked={viewSource}
                    label={labels.sourceSwitch}
                    ariaLabel={viewSource ? labels.sourceHide : labels.sourceShow}
                    onToggle={() => setViewSource((on) => !on)}
                  />
                }
                tags={
                  <>
                    <Tag label={labels.rowsTag(rowCount)} />
                    <Tag label={labels.columnsTag(view.columns.length)} />
                    <SheetsAggregateTag
                      status={status}
                      format={(value) => number.format(value)}
                      labels={labels}
                    />
                    {csvGuard.csv ? <Tag label={labels.csvTag} /> : null}
                    {footerTags}
                  </>
                }
                end={footerEnd}
              />
            </div>
          )
        }
      />
      <DelimitedDownloadDialog
        open={csvOpen}
        onOpenChange={setCsvOpen}
        initialDelimiter={defaultDelimiter(csvDialectOf(doc)?.delimiter)}
        note={
          ids.length > 1 && activeId
            ? labels.csvOneSheet(book.view(activeId)?.name ?? "")
            : undefined
        }
        onDownload={downloadCsv}
        surfaceClassName="sheets-dialog-surface"
      />
      <RenameFileDialog
        open={renameDraft !== null}
        title={labels.renameSpreadsheetTitle}
        description={labels.renameSpreadsheetDescription}
        placeholder={labels.renameSpreadsheetTitle}
        cancelLabel={labels.cancel}
        confirmLabel={labels.renameSpreadsheetConfirm}
        baseName={renameDraft ?? ""}
        onBaseNameChange={setRenameDraft}
        extension=".ycsv"
        surfaceClassName="sheets-dialog-surface"
        onClose={() => setRenameDraft(null)}
        onSubmit={submitRename}
      />
      <SheetsNewSheetDialog
        open={newSheetOpen}
        defaultName={labels.newSheetDefaultName(ids.length + 1)}
        takenRefs={refsExcept()}
        onCreate={({ name, ref }) => {
          setNewSheetOpen(false);
          selectSheet(addSheet(doc, { name, ref }));
        }}
        onClose={() => setNewSheetOpen(false)}
        labels={labels}
      />
      <SheetsSheetDialog
        sheet={
          editingSheetId && editingView
            ? {
                id: editingSheetId,
                name: editingView.name,
                ref: editingView.ref,
              }
            : undefined
        }
        canDelete={ids.length > 1}
        onChange={changeSheet}
        onDelete={deleteSheetWithUndo}
        onClose={() => setEditingSheetId(null)}
        labels={labels}
      />
      {csvGuard.dialog}
      <SheetsShortcutsDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        onReturnFocus={returnFromShortcuts}
        labels={labels}
      />
    </TooltipProvider>
  );
}
