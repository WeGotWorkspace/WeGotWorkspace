import { isExternalAccount } from "@/lib/api/wgw/external-account";
import { Eye, StickyNote } from "lucide-react";
import type { NotesWorkspaceProps } from "@/notes-core/src/notes-workspace-props";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import {
  CollectionSidebarMark,
  CollectionSidebarRow,
} from "@/collection-sidebar/src/collection-sidebar-row";
import { TooltipProvider } from "@/ui/tooltip";
import { CollectionState } from "@/collection-state/src/collection-state";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { TagSidebarSection } from "@/tag/src/tag-sidebar-section";
import { ChangeNotebookDialog } from "@/project-dialog/src/change-notebook-dialog";
import { NotesRenameTagDialog } from "@/notes-core/src/notes-rename-tag-dialog";
import { useNotesFonts } from "@/lib/notes-fonts";
import { NoteDetailView } from "@/note-detail-view/src/note-detail-view";
import { NoteCollabChrome, NoteCollabSession } from "@/note-detail-view/src/note-text-editor-body";
import { MultiSelectionView } from "@/multi-selection-view/src/multi-selection-view";
import { WorkspaceApp } from "@/workspace-app/src/workspace-app";
import { dismissSidebarOverlay } from "@/workspace-shell/src/sidebar-breakpoint";
import { WorkspaceSidebarAccountFooter } from "@/workspace-shell/src/workspace-app-layout";
import { noteBodyToMarkdown } from "@/lib/models/note-body-markdown";
import { cn } from "@/lib/utils";
import { ActionBar } from "@/action-bar/src/action-bar";
import { NotesDetailActionBar } from "@/notes-core/src/notes-detail-action-bar";
import { NotesDetailNotebookSelect } from "@/notes-core/src/notes-detail-notebook-select";
import { NotesDetailLastEdited } from "@/notes-core/src/notes-detail-last-edited";
import { formatNoteDateForList, formatNoteLastEdited } from "@/notes-core/src/notes-date-utils";
import { viewerHasNoTeam } from "@/lib/sharing/collection-share";
import { NotesListPanel } from "@/notes-core/src/notes-list-panel";
import { useNotesController } from "@/notes-core/src/use-notes-controller";
import { projectNoteTitle } from "@/notes-core/src/note-title-projection";
import {
  noteAllowsTagAssignment,
  noteListTitle,
  isValidNewTag,
  noteShowsTags,
} from "@/notes-core/src/notes-note-utils";
import { noteAllowsStructureManage } from "@/notes-core/src/notes-structure-rights";
import { resolveNotesEditorEditable } from "@/notes-core/src/notes-collab-permissions";
import { DOCUMENT_TITLE_DEBOUNCE_MS, useDocumentTitle } from "@/lib/document-title";
import { NoticeBar } from "@/notice-bar/src/notice-bar";
import { useSyncRetryNotice } from "@/notice-bar/src/use-sync-retry-notice";
import { useNotesFailedSync } from "@/notes-core/src/use-notes-failed-sync";
import { useNotesPendingSync } from "@/notes-core/src/use-notes-pending-sync";
import {
  isViewOnlyNotebook,
  notebookViewKey,
  useNotesSidebarModel,
} from "@/notes-core/src/use-notes-sidebar-model";
import type { ListDropZoneProps } from "@/hooks/use-sidebar-list-drag";
import type { NotesNotebookCollection } from "@/lib/models/notes-types";
import type { Note } from "@/lib/models/note";
import { getNotesSyncRunner } from "@/lib/offline/notes/notes-hybrid-operations";
import { useMarkItemOpened } from "@/lib/offline/core/use-mark-item-opened";
import { resolveNotesOfflineUsername } from "@/lib/offline/core/offline-session";
import { searchCollectionSharePrincipals } from "@/lib/api/wgw/calendar";
import { useNoteBodyCollab } from "@/notes-core/src/use-note-body-collab";
import { notesNotebookDialogLabelsFrom } from "@/notes-core/src/notes-labels";
import { NotesNewMenu } from "@/notes-core/src/notes-new-menu";
import { isProjectOwnedNotebook } from "@/notes-core/src/notes-notebook-write";
import {
  NotesMarkdownImportHost,
  type NotesMarkdownImportHostHandle,
} from "@/notes-core/src/notes-markdown-import-host";
import {
  notebookDisplayColor,
  notebookDotColor,
  notesDetailTintStyle,
} from "@/lib/models/notebook-color";
import {
  notebookSelectValueForNotes,
  pendingMoveAfterNotebookCreate,
  type NotebookSelectItem,
} from "@/project-dialog/src/notebook-select";
import { ProjectDialog } from "@/project-dialog/src/project-dialog";
import { personalOwnerLabel } from "@/lib/workspace/workspace-session";
import { Callout } from "@/callout/src/callout";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import { noteDetailMode } from "@/notes-core/src/note-detail-mode";
import "@/notes-core/src/notes-workspace.css";

function NotesSidebarRows({
  notebooks,
  view,
  editLabel,
  viewOnlyLabel,
  hiddenNotebookIds,
  onToggleVisibility,
  onSelect,
  onEdit,
  sidebarDropZoneProps,
  moveToNotebook,
}: {
  notebooks: NotesNotebookCollection[];
  view: string;
  editLabel: string;
  viewOnlyLabel: string;
  hiddenNotebookIds: ReadonlySet<string>;
  onToggleVisibility: (notebookId: string) => void;
  onSelect: (notebookId: string) => void;
  onEdit: (notebook: NotesNotebookCollection) => void;
  sidebarDropZoneProps: (target: string, onDrop: (ids: string[]) => void) => ListDropZoneProps;
  moveToNotebook: (ids: string[], notebook: string) => void;
}) {
  return (
    <>
      {notebooks.map((notebook) => {
        const viewOnly = isViewOnlyNotebook(notebook);
        const dropProps = viewOnly
          ? undefined
          : sidebarDropZoneProps(`nb:${notebook.id}`, (ids) => moveToNotebook(ids, notebook.name));
        const { isDropTarget, ...dropHandlers } = dropProps ?? {};
        return (
          <CollectionSidebarRow
            key={notebook.id}
            name={notebook.name}
            color={notebookDotColor(notebook)}
            selected={view === notebookViewKey(notebook.id) || view === `nb:${notebook.name}`}
            visible={!hiddenNotebookIds.has(notebook.id)}
            onToggleVisibility={() => onToggleVisibility(notebook.id)}
            onSelect={() => onSelect(notebook.id)}
            onEdit={isProjectOwnedNotebook(notebook) ? undefined : () => onEdit(notebook)}
            editLabel={editLabel}
            badges={
              viewOnly ? (
                <CollectionSidebarMark label={viewOnlyLabel}>
                  <Eye className="size-3.5" aria-hidden />
                </CollectionSidebarMark>
              ) : null
            }
            rootProps={{
              ...dropHandlers,
              className: isDropTarget ? "collection-sidebar-row--drop-target" : undefined,
            }}
          />
        );
      })}
    </>
  );
}

export function NotesWorkspace({
  data,
  session,
  labels,
  operations,
  listLoading = false,
  listRefreshing = false,
  bootstrapRevision = 0,
  onRefreshList,
  onLogout,
  className,
  initialView,
  initialNoteId,
  onViewChange,
  onNoteChange,
  syncConflictNoteIds,
  onClearSyncConflicts,
}: NotesWorkspaceProps) {
  const {
    L,
    notes,
    notebooks,
    sharedNotebooks,
    notebookCollections,
    tags,
    active,
    activeAccessLost,
    activeId,
    view,
    viewLabel,
    starred,
    archived,
    selectedIds,
    selectionMode,
    canCreateNote,
    searchQuery,
    searchInputRef,
    moveDialog,
    visibleNotes,
    listSort,
    setListSort,
    workspaceLayoutRef,
    isTouch,
    confirmDialog,
    isItemDragging,
    itemDragHandlers,
    sidebarDropZoneProps,
    selectionBarButtons,
    selectionBar,
    handleSelect,
    enterSelectionFor,
    closeMobileDetail,
    selectView,
    setSearchQuery,
    setMoveDialog,
    moveToNotebook,
    requestMoveToNotebook,
    moveActiveNoteToNotebook,
    assignTagToNotes,
    renameTag,
    createNote,
    noteCreatePending,
    toggleStar,
    toggleArchive,
    openDeleteConfirm,
    toggleNoteTag,
    addNoteTag,
    applyLocalBodyMarkdown,
    updateNote,
    setNotes,
    groups,
    canManageNotebooks,
    notebookDialog,
    setNotebookDialog,
    openCreateNotebookDialog,
    openEditNotebookDialog,
    createNotebookCollection,
    updateNotebookCollection,
    deleteNotebookCollection,
    notebookDeleteDialog,
    patchNotebookShareWith,
    removeSharedNotebook,
    hiddenNotebookIds,
    toggleNotebookVisibility,
  } = useNotesController({
    data,
    labels,
    listLoading,
    operations,
    bootstrapRevision,
    initialView,
    initialNoteId,
    onViewChange,
    onNoteChange,
  });

  const [focusTitleAfterCreate, setFocusTitleAfterCreate] = useState(false);
  const [renameTagDialog, setRenameTagDialog] = useState<{ tag: string } | null>(null);
  const openRenameTagDialog = useCallback((tag: string) => {
    setRenameTagDialog({ tag });
  }, []);
  const beginCreateNote = useCallback(() => {
    createNote();
    setFocusTitleAfterCreate(true);
  }, [createNote]);
  const selectViewClearingTitleFocus = useCallback(
    (nextView: string) => {
      setFocusTitleAfterCreate(false);
      selectView(nextView);
    },
    [selectView],
  );
  const handleSelectClearingTitleFocus = useCallback(
    (id: string, event: ReactMouseEvent) => {
      setFocusTitleAfterCreate(false);
      handleSelect(id, event);
    },
    [handleSelect],
  );

  const {
    primarySidebarItems,
    ownedNotebooks,
    sharedNotebooks: sharedNotebookRows,
    tagSidebarTags,
    showTagsSection,
    selectedTag,
  } = useNotesSidebarModel({
    labels: L,
    view,
    notebooks,
    sharedNotebooks,
    notebookCollections,
    tags,
    selectView: selectViewClearingTitleFocus,
    sidebarDropZoneProps,
    moveToNotebook: requestMoveToNotebook,
    assignTagToNotes,
  });

  const online = useSyncExternalStore(subscribeBrowserOnline, getConnectivitySnapshot, () => true);

  const activeNotebook = useMemo(() => {
    if (!active) return null;
    return (
      [...ownedNotebooks, ...sharedNotebookRows].find(
        (item) =>
          item.id === active.notebookId ||
          item.id === active.notebook ||
          item.name === active.notebook,
      ) ?? null
    );
  }, [active, ownedNotebooks, sharedNotebookRows]);
  const selectNotebooks = useMemo(
    () =>
      [...ownedNotebooks, ...sharedNotebookRows].filter(
        (notebook) => !isViewOnlyNotebook(notebook),
      ),
    [ownedNotebooks, sharedNotebookRows],
  );
  const importHostRef = useRef<NotesMarkdownImportHostHandle>(null);
  const onMarkdownImported = useCallback(
    (notebook: NotesNotebookCollection, imported: Note[]) => {
      const ids = new Set(imported.map((note) => note.id));
      setNotes((prev) => [...imported, ...prev.filter((note) => !ids.has(note.id))]);
      selectViewClearingTitleFocus(notebookViewKey(notebook.id));
    },
    [selectViewClearingTitleFocus, setNotes],
  );
  const pendingMoveAfterCreateRef = useRef<string[] | null>(null);
  const [createdMoveDraft, setCreatedMoveDraft] = useState<NotebookSelectItem | null>(null);
  const openCreateNotebook = useCallback(
    (moveNoteIds?: string[]) => {
      pendingMoveAfterCreateRef.current = moveNoteIds?.length ? moveNoteIds : null;
      openCreateNotebookDialog();
    },
    [openCreateNotebookDialog],
  );

  const offlineUsername = resolveNotesOfflineUsername(session.user.username);
  useMarkItemOpened("notes", offlineUsername, active?.id);
  // Archived: read-only until restored (#1535). Restore and delete stay.
  const noteArchived = !!active && !!archived[active.id];
  const { noteBodyCollab, accessLost: roomAccessLost } = useNoteBodyCollab({
    active,
    archived: noteArchived,
    username: session.user.username,
    displayName: session.user.displayName,
    offlineUsername,
  });
  const noteEditable = resolveNotesEditorEditable(
    active?.myRights ??
      (activeNotebook?.myRights
        ? { mayEditContent: activeNotebook.myRights.mayWriteAll === true }
        : null),
    false,
  );
  // The open note left the list with its notebook: an open live room reports
  // the loss itself (its next poll is refused), and leaves the session; without
  // a room there is nothing to wait for.
  const accessLost = roomAccessLost || (activeAccessLost && !noteBodyCollab);
  const shareReadOnly = !noteEditable || accessLost || activeAccessLost;
  const noteReadOnly = shareReadOnly || noteArchived;
  const noteCanArchive = active ? noteAllowsStructureManage(active) : true;
  const activeShowsTags = active ? noteShowsTags(active) : true;
  const activeAllowsTagAssignment = active ? noteAllowsTagAssignment(active, !noteReadOnly) : false;

  const pendingNoteIds = useNotesPendingSync(offlineUsername, bootstrapRevision);
  const failedSyncCount = useNotesFailedSync(
    offlineUsername,
    bootstrapRevision,
    syncConflictNoteIds,
  );

  // See `noteDetailMode`: the open note stays up while a clicked one opens (no
  // flash of the empty state), but read-only, so typing cannot land in it.
  const detailMode = noteDetailMode(selectedIds, active?.id);
  const showSingleNoteDetail = detailMode !== "empty";
  const noteInputLocked = noteReadOnly || detailMode === "opening";
  const notesFonts = useNotesFonts();
  const notesDetailTint =
    showSingleNoteDetail && active ? notebookDisplayColor(active, notebookCollections) : undefined;
  const collabSessionActive = showSingleNoteDetail && noteBodyCollab != null;

  const searchSharePrincipals = useCallback(
    async (query: string) => searchCollectionSharePrincipals(query, session.user.username),
    [session.user.username],
  );

  const wrapDetailWithCollab = useCallback(
    (children: ReactNode) => {
      if (!collabSessionActive || !active || !noteBodyCollab) return children;
      return (
        <NoteCollabSession
          key={noteBodyCollab.urls.room ?? active.id}
          initialMarkdown={noteBodyToMarkdown(active.body)}
          userName={noteBodyCollab.userName}
          username={noteBodyCollab.username}
          urls={noteBodyCollab.urls}
          wire={noteBodyCollab.wire}
          localDisplayName={noteBodyCollab.userName}
          readOnly={shareReadOnly}
          documentTitle={active.title?.trim() || L.titlePlaceholder}
          onBodyMarkdownChange={(markdown, source) => {
            applyLocalBodyMarkdown(active.id, markdown, {
              bumpDate: source !== "hydrate",
            });
          }}
        >
          {children}
        </NoteCollabSession>
      );
    },
    [
      active,
      applyLocalBodyMarkdown,
      collabSessionActive,
      L.titlePlaceholder,
      noteBodyCollab,
      shareReadOnly,
    ],
  );

  const handleRetrySync = useCallback(async () => {
    onClearSyncConflicts?.();
    if (!offlineUsername) return;
    await getNotesSyncRunner(offlineUsername)
      .flush()
      .finally(() => onRefreshList?.());
  }, [offlineUsername, onClearSyncConflicts, onRefreshList]);

  const syncNotice = useSyncRetryNotice({
    id: "sync:notes",
    active: failedSyncCount > 0,
    title: L.syncFailedNotice,
    retryLabel: L.retrySync,
    onRetry: handleRetrySync,
  });

  const noteTitleActive = showSingleNoteDetail;
  const browserTitleContext = noteTitleActive && active ? noteListTitle(active) : viewLabel;
  useDocumentTitle(browserTitleContext, {
    // Debounce the tab title while the open note is edited.
    debounceMs: noteTitleActive ? DOCUMENT_TITLE_DEBOUNCE_MS : 0,
    flushKey: activeId ?? view,
  });

  return (
    <TooltipProvider delayDuration={300}>
      <WorkspaceApp
        ref={workspaceLayoutRef}
        initialDetailOpenMobile={Boolean(initialNoteId)}
        detailScrollResetKey={showSingleNoteDetail && active ? active.id : ""}
        workspaceRoot={{
          className: cn("notes-workspace note-detail-desk", className),
          style: notesDetailTintStyle(notesDetailTint) as CSSProperties | undefined,
        }}
        sidebar={(c) => (
          <AppSidebar
            settingsAppId="notes"
            open={c.sidebarOpen}
            onCloseMobile={c.closeSidebar}
            footer={<WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />}
            primaryButton={
              <NotesNewMenu
                labels={L}
                disabled={!canCreateNote}
                onCreateNote={() => {
                  beginCreateNote();
                  dismissSidebarOverlay(c.closeSidebar);
                }}
                onCreateNotebook={canManageNotebooks ? () => openCreateNotebook() : undefined}
                onImportMarkdown={
                  operations?.markdownImport && !isExternalAccount()
                    ? () => {
                        importHostRef.current?.openPicker();
                        dismissSidebarOverlay(c.closeSidebar);
                      }
                    : undefined
                }
                importOffline={!online}
              />
            }
          >
            <SidebarSection items={primarySidebarItems} />
            {ownedNotebooks.length > 0 ? (
              <SidebarSection title={L.sectionNotebooks}>
                <NotesSidebarRows
                  notebooks={ownedNotebooks}
                  view={view}
                  editLabel={L.edit}
                  viewOnlyLabel={L.viewOnly}
                  hiddenNotebookIds={hiddenNotebookIds}
                  onToggleVisibility={toggleNotebookVisibility}
                  onSelect={(notebookId) =>
                    selectViewClearingTitleFocus(notebookViewKey(notebookId))
                  }
                  onEdit={openEditNotebookDialog}
                  sidebarDropZoneProps={sidebarDropZoneProps}
                  moveToNotebook={requestMoveToNotebook}
                />
              </SidebarSection>
            ) : null}
            {sharedNotebookRows.length > 0 ? (
              <SidebarSection title={L.sidebarSharedWithMe}>
                <NotesSidebarRows
                  notebooks={sharedNotebookRows}
                  view={view}
                  editLabel={L.edit}
                  viewOnlyLabel={L.viewOnly}
                  hiddenNotebookIds={hiddenNotebookIds}
                  onToggleVisibility={toggleNotebookVisibility}
                  onSelect={(notebookId) =>
                    selectViewClearingTitleFocus(notebookViewKey(notebookId))
                  }
                  onEdit={openEditNotebookDialog}
                  sidebarDropZoneProps={sidebarDropZoneProps}
                  moveToNotebook={requestMoveToNotebook}
                />
              </SidebarSection>
            ) : null}
            {showTagsSection ? (
              <TagSidebarSection
                title={L.sectionTags}
                tags={tagSidebarTags}
                className="notes-sidebar-tags"
                rowClassName="notes-sidebar-tags__row"
                itemClassName="notes-sidebar-tags__item"
              />
            ) : null}
          </AppSidebar>
        )}
        list={(c) => ({
          ...NotesListPanel({
            L,
            sidebarOpen: c.sidebarOpen,
            onToggleSidebar: c.toggleSidebar,
            viewLabel,
            selectedIds,
            selectionMode: selectionMode || selectedIds.length > 1,
            listLoading,
            listRefreshing,
            visibleNotes,
            searchQuery,
            setSearchQuery,
            searchInputRef,
            view,
            isTouch,
            starred,
            archived,
            activeId,
            isItemDragging,
            handleSelect: handleSelectClearingTitleFocus,
            enterSelectionFor,
            itemDragHandlers,
            openDeleteConfirmForArchive: openDeleteConfirm,
            toggleStar,
            toggleArchive,
            selectionBar,
            onRefreshList,
            onEditTag: selectedTag ? () => openRenameTagDialog(selectedTag) : undefined,
            pendingNoteIds,
            notebookCollections,
            listSort,
            onListSortChange: setListSort,
          }),
          listTop: <NoticeBar label={L.noticeBarLabel} notices={[syncNotice]} />,
        })}
        detailWrapper={(children) => wrapDetailWithCollab(children)}
        actionBar={(c) =>
          showSingleNoteDetail ? (
            <NotesDetailActionBar
              active={active}
              labels={L}
              archived={archived}
              starred={starred}
              closeMobileDetail={closeMobileDetail}
              backLabel={viewLabel}
              toggleStar={toggleStar}
              toggleArchive={toggleArchive}
              canArchive={noteCanArchive}
              presence={collabSessionActive ? <NoteCollabChrome variant="header" /> : undefined}
              withExportMenu={collabSessionActive}
            />
          ) : c.detailOpenMobile ? (
            <ActionBar onBack={closeMobileDetail} backLabel={viewLabel} />
          ) : null
        }
        detail={() => {
          if (selectedIds.length > 1) {
            return (
              <MultiSelectionView
                count={selectedIds.length}
                label="Multiple selection"
                title={(count) => `${count} ${count === 1 ? "note" : "notes"} selected`}
                actions={selectionBarButtons}
              />
            );
          }
          if (noteCreatePending && !active) {
            return <CollectionState variant="loading">{L.detailCreatingNote}</CollectionState>;
          }
          if (!showSingleNoteDetail || !active) {
            return (
              <CollectionState icon={<StickyNote className="size-12" />}>
                {L.emptyDetail}
              </CollectionState>
            );
          }
          return (
            <>
              {accessLost ? (
                <Callout
                  severity="warning"
                  title={L.accessLostTitle}
                  message={L.accessLostMessage}
                />
              ) : null}
              <NoteDetailView
                noteId={active.id}
                typography={notesFonts}
                contentRevision={formatNoteDateForList(active.date)}
                title={active.title ?? ""}
                storedTitle={active.title ?? null}
                titlePlaceholder={L.titlePlaceholder}
                autoFocusTitle={focusTitleAfterCreate && !noteInputLocked}
                onAutoFocusTitleConsumed={() => setFocusTitleAfterCreate(false)}
                onTitleChange={
                  noteInputLocked
                    ? undefined
                    : (title) => projectNoteTitle(setNotes, active.id, title)
                }
                onTitleEdit={
                  // Saved like a collab title: no "Saved" toast.
                  noteInputLocked
                    ? undefined
                    : (title) => updateNote(active.id, { title }, { autoSaveToast: false })
                }
                tags={active.tags}
                availableTags={tags.filter(isValidNewTag)}
                acceptTag={isValidNewTag}
                rejectHint={L.tagCharsetHint}
                showTags={activeShowsTags}
                onTagAdd={
                  activeAllowsTagAssignment ? (tag) => addNoteTag(active.id, tag) : undefined
                }
                onTagRemove={
                  activeAllowsTagAssignment ? (tag) => toggleNoteTag(active.id, tag) : undefined
                }
                pullQuote={active.pullQuote}
                body={active.body}
                collab={accessLost ? undefined : noteBodyCollab}
                readOnly={noteInputLocked}
                eyebrow={
                  <>
                    <NotesDetailNotebookSelect
                      active={active}
                      labels={L}
                      archived={archived}
                      notebooks={selectNotebooks}
                      onMoveToNotebook={moveActiveNoteToNotebook}
                      onCreateNotebook={
                        canManageNotebooks ? () => openCreateNotebook([active.id]) : undefined
                      }
                      notebookColor={activeNotebook?.color}
                      readOnly={shareReadOnly}
                    />
                    <NotesDetailLastEdited
                      lastEdited={formatNoteLastEdited(active)}
                      editedLabel={L.editedLabel}
                    />
                  </>
                }
              />
            </>
          );
        }}
      />

      <ChangeNotebookDialog
        open={!!moveDialog}
        notebooks={selectNotebooks}
        value={notebookSelectValueForNotes(notes, moveDialog?.ids, selectNotebooks)}
        createdNotebook={createdMoveDraft}
        labels={L}
        fieldLabel={L.importDestinationLegend}
        onClose={() => {
          setMoveDialog(null);
          setCreatedMoveDraft(null);
        }}
        onNotebookChange={(notebook) => {
          if (moveDialog) moveToNotebook(moveDialog.ids, notebook.id || notebook.name);
        }}
        onCreateNotebook={canManageNotebooks && moveDialog ? () => openCreateNotebook() : undefined}
      />

      <ProjectDialog
        dialog={notebookDialog}
        groups={groups}
        personalOwnerLabel={personalOwnerLabel(session)}
        onClose={() => {
          pendingMoveAfterCreateRef.current = null;
          setNotebookDialog(null);
        }}
        onConfirm={(input) => {
          if (!notebookDialog) return;
          if (notebookDialog.mode === "create") {
            void createNotebookCollection(input).then((created) => {
              const pending = pendingMoveAfterNotebookCreate(
                created,
                pendingMoveAfterCreateRef.current,
              );
              pendingMoveAfterCreateRef.current = null;
              if (pending) {
                moveToNotebook(pending.ids, pending.notebook);
                return;
              }
              if (created && moveDialog) {
                setCreatedMoveDraft({
                  id: created.id,
                  name: created.name,
                  color: created.color,
                });
              }
            });
            return;
          }
          void updateNotebookCollection(notebookDialog.listId, input);
        }}
        share={
          notebookDialog?.mode === "edit" && notebookDialog.mayShare
            ? {
                online,
                noTeam: viewerHasNoTeam(data.groups),
                onSearchPrincipals: searchSharePrincipals,
                onPatchShareWith: patchNotebookShareWith,
              }
            : undefined
        }
        onRemoveShared={
          notebookDialog?.mode === "edit" && notebookDialog.isSharee
            ? () => {
                void removeSharedNotebook(notebookDialog.listId);
              }
            : undefined
        }
        onDelete={
          notebookDialog?.mode === "edit" && notebookDialog.mayDelete
            ? () => {
                void deleteNotebookCollection(notebookDialog.listId);
              }
            : undefined
        }
        labels={notesNotebookDialogLabelsFrom(L)}
        contentClassName="notes-dialog-surface"
      />

      {notebookDeleteDialog}
      <NotesRenameTagDialog
        open={renameTagDialog !== null}
        tag={renameTagDialog?.tag ?? ""}
        existingTags={tags}
        labels={L}
        onClose={() => setRenameTagDialog(null)}
        onRename={(next) => {
          if (renameTagDialog) renameTag(renameTagDialog.tag, next);
        }}
      />
      <NotesMarkdownImportHost
        ref={importHostRef}
        operations={operations}
        labels={L}
        notebooks={selectNotebooks}
        currentNotebookId={view.startsWith("nb:") ? view.slice(3) : null}
        createNotebook={(name) =>
          createNotebookCollection({ name, color: null }, { requireServer: true })
        }
        offline={!online}
        onImported={onMarkdownImported}
      />
      {confirmDialog}
    </TooltipProvider>
  );
}
