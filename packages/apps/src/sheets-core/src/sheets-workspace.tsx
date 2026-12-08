import { useReportGoTo } from "@/sheets-core/src/interop/use-report-go-to";
import { SheetsImportReportFor } from "@/sheets-core/src/interop/sheets-import-report-dialog";
import { guardedUndo } from "@/sheets-core/src/collab/undo";
import { useIsMobile } from "@/hooks/use-mobile";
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
  MessageSquarePlus,
  Pencil,
  SquareArrowOutUpRight,
  ListX,
} from "lucide-react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { DelimitedDownloadDialog, defaultDelimiter } from "@/dialogs/src/delimited-download-dialog";
import { csvDialectOf } from "@/sheets-core/src/model/file";
import { DropdownMenu, type DropdownMenuEntry } from "@/menu-dropdown/src/dropdown-menu";
import { SheetsRuleNoticeContext } from "@/sheets-core/src/sheets-rule-notice";
import { useAppToast } from "@/hooks/use-app-toast";
import { NoticeBar } from "@/notice-bar/src/notice-bar";
import { useSheetsSizeNotice } from "@/sheets-core/src/use-sheets-size-notice";
import { useSheetsHeaderOffer } from "@/sheets-core/src/use-sheets-header-offer";
import { FormatBarIconButton } from "@/format-bar/src/format-bar";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { Button, IconButton } from "@/button/src/button";
import { RenameFileDialog } from "@/dialogs/src/rename-file-dialog";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import { cn } from "@/lib/utils";
import { SheetsFooterTags } from "@/sheets-core/src/sheets-footer-tags";
import type { AutosaveStatus } from "@/ui/autosave-status";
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
  setSheetHidden,
  renameSheet,
  setBookField,
  setSheetField,
  updateColumns,
  setSheetDefs,
  renameColumn,
} from "@/sheets-core/src/model/ops";
import { bookOf } from "@/sheets-core/src/model/workbook";
import { columnNamesShown, setColumnNamesRow } from "@/sheets-core/src/model/header-row";
import { defUsage } from "@/sheets-core/src/model/def-usage";
import { SheetsFormatBar } from "@/sheets-core/src/sheets-format-bar";
import { sheetsLabels, type SheetsLabels } from "@/sheets-core/src/sheets-labels";
import { sheetsPhoneMenuItems } from "@/sheets-core/src/sheets-phone-menu-items";
import { sheetRefProblem } from "@/sheets-core/src/model/sheet-ref";
import { SheetsNewSheetDialog } from "@/sheets-core/src/sheets-new-sheet-dialog";
import { setBookDefsRenaming } from "@/sheets-core/src/model/def-rename";
import { SheetsNamedValuesPage } from "@/sheets-core/src/sheets-named-values";
import { SheetsSettingsPanel } from "@/sheets-core/src/sheets-settings-panel";
import { SheetsSheetDialog, type SheetSettingsPatch } from "@/sheets-core/src/sheets-sheet-dialog";
import { SheetsSheetNav } from "@/sheets-core/src/sheets-sheet-nav";
import { splitSheets } from "./sheet-visibility";
import { isShortcutsHelpKey, matchFormatShortcut } from "@/sheets-core/src/sheets-shortcuts";
import { SheetsShortcutsDialog } from "@/sheets-core/src/sheets-shortcuts-dialog";
import { FilterIcon } from "@/sheets-core/src/grid/grid-filter";
import { isFiltering } from "@/sheets-core/src/filter/filter";
import { useSheetFilter } from "@/sheets-core/src/filter/filter-store";
import { useSheetsBook } from "@/sheets-core/src/use-sheets-book";
import { useSheetsDownloads } from "@/sheets-core/src/use-sheets-downloads";
import { useSheetsCommands } from "@/sheets-core/src/use-sheets-commands";
import { useSheetsMerge } from "@/sheets-core/src/use-sheets-merge";
import { useSheetsCsvGuard } from "@/sheets-core/src/use-sheets-csv-guard";
import { SheetsSourcePane } from "@/sheets-core/src/sheets-source-pane";
import { SourceSwitch } from "@/ui/source-switch";
import { anchorAt, cellLabel } from "@/sheets-core/src/comments/cell-comments";
import { useSheetsCommentActivation } from "@/sheets-core/src/comments/use-sheets-comment-activation";
import { SheetsCommentDots } from "@/sheets-core/src/comments/sheets-comment-dots";
import { SheetsCommentPopover } from "@/sheets-core/src/comments/sheets-comment-popover";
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
  /** After the title and its rename pencil: who is in the spreadsheet now. */
  headerPeople?: ReactNode;
  /** Opens the Drive share dialog for this file; Share shows only when set (Docs' rights). */
  onShare?: () => void;
  /** The collab save's state: the sheet settings dialog shows it as Saving / Unsaved / Saved. */
  saveStatus?: AutosaveStatus;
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
  /** The file's API path: its pending import report is shown once, with links to its cells. */
  importReportPath?: string | null;
  /** The document (its room), so a person's filter of each sheet survives a refresh (#2654). */
  filterKey?: string;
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
  headerPeople,
  onShare,
  footerTags,
  saveStatus = "saved",
  footerEnd,
  notice,
  onSaveAsYcsv,
  onBackToHome,
  comments,
  readOnly = false,
  importReportPath = null,
  filterKey,
}: SheetsWorkspaceProps) {
  const { book, values, undo, version } = useSheetsBook(doc, engine);
  const csvGuard = useSheetsCsvGuard({ doc, undo, onSaveAsYcsv, labels });
  const [viewSource, setViewSource] = useState(false);
  const { allIds, ids, mountIds, navItems, hiddenNavItems } = splitSheets(book);
  const [active, setActive] = useState<{ id: string; sel?: Selection; focus?: boolean }>(() => ({
    id: initialSheetId && mountIds.includes(initialSheetId) ? initialSheetId : (mountIds[0] ?? ""),
  }));
  const activeId = mountIds.includes(active.id) ? active.id : (mountIds[0] ?? "");
  const view = book.view(activeId);
  const [filter, setFilter] = useSheetFilter(filterKey, activeId);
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
  const setSettingsOpen = setSettingsOpenState;
  /**
   * "Column settings…" from a context menu names the column under the pointer, which with
   * several columns selected is not the active cell's. It holds while that selection does.
   */
  const [menuColumn, setMenuColumn] = useState<{ col: number; sel: Selection } | null>(null);
  const [settingsFocus, setSettingsFocus] = useState(0);
  const settingsRef = useRef<HTMLDivElement>(null);
  const openColumnSettings = (col: number) => {
    setMenuColumn({ col, sel: selection });
    setSettingsOpen(true);
    setSettingsFocus((n) => n + 1);
  };
  // Focus moves into the panel once it is open (it is inert while closed), after the menu closed.
  useEffect(() => {
    if (!settingsFocus) return;
    const frame = requestAnimationFrame(() =>
      settingsRef.current
        ?.querySelector<HTMLElement>("input, select, button[role='combobox'], textarea")
        ?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [settingsFocus]);
  /** The thread whose card is open, as a popover on its cell. */
  const [openThreadId, setOpenThreadId] = useState<string | null>(null);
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
  useSheetsCommentActivation(commentCells, setOpenThreadId);
  const activeCellThread = commentCells.openAt.get(
    cellKey(activeId, selection.active.r, selection.active.c),
  );
  const activeCellThreadInfo = commentCells.threads.find((item) => item.id === activeCellThread);
  const threadItems = (activeCellThreadInfo ? [activeCellThreadInfo] : []).map((t) => ({
    id: "show-comments",
    label: labels.showComments(t.messages.length),
    onSelect: () => setOpenThreadId(t.id),
  }));

  const selectSheet = useCallback((sheetId: string, sel?: Selection, focus?: boolean) => {
    setPage("sheet");
    setSelection(sel ?? single({ r: 0, c: 0 }));
    setActive({ id: sheetId, sel, focus });
  }, []);
  const { goToRef, canGoTo, goTo } = useReportGoTo({
    book,
    ids,
    gridActiveFor: (id) => id === activeId && page === "sheet",
    selectCell: (id, cell) => selectSheet(id, single(cell), true),
  });
  // An undo or redo step of another sheet switches to it and keeps the keyboard in the grid.
  const onStepElsewhere = useCallback(
    (sheetId: string, sel: Selection | undefined) => selectSheet(sheetId, sel, true),
    [selectSheet],
  );

  // The workbook's `name` is the document name (header + file name, renamed like a Doc).
  const title = fileTitle ?? text(bookOf(doc).get("name")) ?? labels.untitled;
  const { state, commands } = useSheetsCommands(doc, view!, selection, version);
  const merge = useSheetsMerge(doc, view!, selection, readOnly, labels, editorRef);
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
    allIds.filter((id) => id !== sheetId).map((id) => book.view(id)?.ref ?? "");
  const changeSheet = (sheetId: string, patch: SheetSettingsPatch) => {
    if (patch.name !== undefined) setSheetField(doc, sheetId, "name", patch.name);
    // A ref another sheet already has (any case) is refused (YCSV §3.2).
    if (patch.ref !== undefined && !sheetRefProblem(patch.ref, refsExcept(sheetId)))
      renameSheet(doc, sheetId, patch.ref);
    if ("tabColor" in patch) setSheetField(doc, sheetId, "tab_color", patch.tabColor);
    if (patch.header === undefined) return;
    // Refused (row 1 has a formula): nothing changed, so no Undo on the toast.
    if (!setColumnNamesRow({ doc, id: sheetId }, patch.header)) toast.show(labels.headerRowFormula);
    else showAction(patch.header ? labels.headerRowOn : labels.headerRowOff);
  };

  // Format chords the grid doesn't know (⌘B, ⌘I, ⌘⇧L/E/R, ⌘⇧1/4/5), also while editing a cell.
  const activeCellLabel = cellLabel(book, activeId, selection.active.r, selection.active.c);
  const startComment = () => {
    if (!comments?.canComment) return;
    const anchor = anchorAt(book, activeId, selection.active.r, selection.active.c);
    if (!anchor) return;
    // One comment per cell: a cell that has one opens its card.
    if (activeCellThread) setOpenThreadId(activeCellThread);
    else comments.startDraft(anchor, activeCellLabel);
  };
  const sizeNotice = useSheetsSizeNotice(book, allIds, version, labels);
  const headerOffer = useSheetsHeaderOffer(doc, labels, readOnly);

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
  // ⌘Z / ⌘⇧Z outside the grid and text fields (the settings panel, a closed menu, the body):
  // the grid answers its own keys, so this takes only what it left alone. Rule changes and
  // the other panel edits are steps of the same undo stack.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.code !== "KeyZ") return;
      const mac = /Mac|iPhone|iPad/.test(navigator.platform);
      if (!(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input,textarea,select,[contenteditable=true],[role=dialog]")) return;
      event.preventDefault();
      if (event.shiftKey) undo.redo();
      else if (undo.canUndo()) guardedUndo(doc, undo);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, undo]);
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

  const { downloadXlsx, downloadCsv, csvOpen, setCsvOpen } = useSheetsDownloads({
    doc,
    book,
    values,
    activeId,
    sheetCount: ids.length,
    title: fileTitle ?? title,
    labels,
    toast,
  });

  // Less used header actions sit behind ⋮.
  // Phones: Share and the comments toggle join them, as Docs does.
  const isMobile = useIsMobile();
  const moreItems: DropdownMenuEntry[] = [
    ...(isMobile ? sheetsPhoneMenuItems({ labels, onShare }) : []),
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
  ];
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
              hiddenSheets={hiddenNavItems}
              onHide={(sheetId) => setSheetHidden(doc, sheetId, true)}
              onShow={(sheetId) => setSheetHidden(doc, sheetId, false)}
              readOnly={readOnly}
              namedValuesOpen={page === "names"}
              onOpenNamedValues={() => setPage("names")}
              labels={labels}
            />
          </AppSidebar>
        }
        panel={
          <>
            <div
              ref={settingsRef}
              className="workspace-app-layout__panel sheets-workspace__settings"
              data-open={settingsOpen && page === "sheet" ? "true" : "false"}
              inert={!settingsOpen || page !== "sheet"}
            >
              <SheetsRuleNoticeContext.Provider value={showAction}>
                <SheetsSettingsPanel
                  column={
                    menuColumn?.sel === selection ? view?.columns[menuColumn.col] : state.column
                  }
                  onChangeColumn={(colId, patch) =>
                    updateColumns({ doc, id: activeId }, [colId], patch)
                  }
                  columnRefs={view?.columns.map((col) => col.ref) ?? []}
                  onRenameColumn={(colId, ref) => renameColumn({ doc, id: activeId }, colId, ref)}
                  onClose={() => setSettingsOpen(false)}
                  lists={listNames}
                  labels={labels}
                />
              </SheetsRuleNoticeContext.Provider>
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
              <>
                {readOnly ? null : (
                  <IconButton
                    label={labels.renameSpreadsheet}
                    icon={<Pencil />}
                    size="sm"
                    variant="outline"
                    className="sheets-workspace__rename"
                    onClick={onRename ?? (() => setRenameDraft(title))}
                  />
                )}
                {headerPeople}
              </>
            }
            actions={
              <>
                {onShare && !isMobile ? (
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
                      merge={merge}
                      filter={
                        <>
                          <FormatBarIconButton
                            size="lg"
                            label={labels.filterOn}
                            icon={<FilterIcon filtered={isFiltering(filter)} />}
                            active={!!filter}
                            toggle
                            onClick={() => setFilter(filter ? null : { excluded: {} })}
                          />
                          {isFiltering(filter) ? (
                            <FormatBarIconButton
                              size="lg"
                              label={labels.filterClearAll}
                              icon={<ListX aria-hidden />}
                              onClick={() => setFilter({ excluded: {} })}
                            />
                          ) : null}
                        </>
                      }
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
                      key={activeId}
                      book={book}
                      sheetId={activeId}
                      filterKey={filterKey}
                      values={values}
                      undo={undo}
                      readOnly={readOnly}
                      onAction={showAction}
                      onPasteHeader={headerOffer.onPasteHeader}
                      onStepElsewhere={onStepElsewhere}
                      goToRef={goToRef}
                      initialSel={active.id === activeId ? active.sel : undefined}
                      onSelectionChange={setSelection}
                      onOpenColumnSettings={page === "sheet" ? openColumnSettings : undefined}
                      onStatusChange={setStatus}
                      showStatus={false}
                      awareness={awareness}
                      user={user}
                      focusModel={focusModel}
                      touchVariant={touchVariant}
                      autoFocus={autoFocus || (active.id === activeId && active.focus === true)}
                      cellMenuExtras={[...merge.menuItems, ...threadItems]}
                    />
                    {comments ? (
                      <>
                        <SheetsCommentDots
                          cells={commentCells}
                          sheetId={activeId}
                          activeThreadId={openThreadId}
                          openLabel={labels.openComment}
                          onOpen={(id) => setOpenThreadId((now) => (now === id ? null : id))}
                        />
                        {openThreadId ? (
                          <SheetsCommentPopover
                            threadId={openThreadId}
                            comments={comments}
                            cells={commentCells}
                            labels={labels}
                            onClose={() => setOpenThreadId(null)}
                          />
                        ) : null}
                      </>
                    ) : null}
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
                  <SheetsFooterTags
                    rows={rowCount}
                    columns={view.columns.length}
                    status={status}
                    format={(value) => number.format(value)}
                    state={state}
                    csv={Boolean(csvGuard.csv)}
                    labels={labels}
                    extra={footerTags}
                  />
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
        defaultName={labels.newSheetDefaultName(allIds.length + 1)}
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
                header: columnNamesShown({ doc, id: editingSheetId }),
                tabColor: editingView.tabColor,
              }
            : undefined
        }
        canDelete={ids.length > 1}
        onChange={changeSheet}
        onDelete={deleteSheetWithUndo}
        onClose={() => setEditingSheetId(null)}
        saveStatus={saveStatus}
        labels={labels}
      />
      {csvGuard.dialog}
      <SheetsImportReportFor apiPath={importReportPath} canGoTo={canGoTo} onGoTo={goTo} />
      <SheetsShortcutsDialog
        open={shortcutsOpen}
        onOpenChange={setShortcutsOpen}
        onReturnFocus={returnFromShortcuts}
        labels={labels}
      />
    </TooltipProvider>
  );
}
