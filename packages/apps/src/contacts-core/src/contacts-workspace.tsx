import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ContactsImportChip } from "@/contacts-core/src/contacts-import-chip";
import { useLocalImportStatus } from "@/lib/contacts-import/use-local-import-status";
import { Button } from "@/button/src/button";
import {
  useContactsProjectHiddenIds,
  useLeaveProjectHiddenView,
} from "@/contacts-core/src/use-contacts-hidden-ids";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { MultiSelectionView } from "@/multi-selection-view/src/multi-selection-view";
import { WorkspaceApp } from "@/workspace-app/src/workspace-app";
import { dismissSidebarOverlay } from "@/workspace-shell/src/sidebar-breakpoint";
import { WorkspaceSidebarAccountFooter } from "@/workspace-shell/src/workspace-app-layout";
import { FileDropOverlay } from "@/file-drop-overlay/src/file-drop-overlay";
import { cn } from "@/lib/utils";
import { TooltipProvider } from "@/ui/tooltip";
import {
  loadCalendarDirectoryGroups,
  searchCollectionSharePrincipals,
} from "@/lib/api/wgw/calendar";
import { viewerHasNoTeam } from "@/lib/sharing/collection-share";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import { ContactsDetailActionBar } from "@/contacts-core/src/contacts-detail-action-bar";
import { ContactsDetailAddressBookSelect } from "@/contacts-core/src/contacts-detail-address-book-select";
import { ContactsDetailView } from "@/contacts-core/src/contacts-detail-view";
import { ContactsListPanel } from "@/contacts-core/src/contacts-list-panel";
import { ContactsNewMenu } from "@/contacts-core/src/contacts-new-menu";
import {
  ContactsAddressBookDialog,
  contactsAddressBookDialogLabelsFrom,
} from "@/contacts-core/src/contacts-addressbook-dialog";
import { contactDisplayName } from "@/lib/models/contacts-display";
import { firstEnabledAddressBookId } from "@/contacts-core/src/contacts-addressbook-color";
import {
  ContactsCreateGroupDialog,
  contactsCreateGroupDialogLabelsFrom,
} from "@/contacts-core/src/contacts-create-group-dialog";
import {
  ContactsEditGroupDialog,
  contactsEditGroupDialogLabelsFrom,
} from "@/contacts-core/src/contacts-edit-group-dialog";
import { ContactsSidebarBookRows } from "@/contacts-core/src/contacts-sidebar-book-rows";
import { ContactsSidebarGroupRows } from "@/contacts-core/src/contacts-sidebar-group-rows";
import {
  ContactsImportDialog,
  contactsImportDialogLabelsFrom,
} from "@/contacts-core/src/contacts-import-dialog";
import {
  contactsBookViewKey,
  writableGroupAddressBooks,
} from "@/contacts-core/src/contacts-addressbook-write";
import { VCF_FILE_ACCEPT } from "@/contacts-core/src/contacts-vcard-import";
import { contactDetailGroupTags } from "@/contacts-core/src/contacts-detail-groups";
import {
  canWriteContactGroup,
  contactAndGroupShareAddressBook,
  contactsGroupViewKey,
  contactsDownloadTotal,
} from "@/contacts-core/src/contacts-group-utils";
import type { ContactsWorkspaceProps } from "@/contacts-core/src/contacts-workspace-props";
import { useContactsController } from "@/contacts-core/src/use-contacts-controller";
import { useContactsAddressBookMutations } from "@/contacts-core/src/use-contacts-addressbook-mutations";
import { useDocumentTitle } from "@/lib/document-title";
import { NoticeBar } from "@/notice-bar/src/notice-bar";
import { useSyncRetryNotice } from "@/notice-bar/src/use-sync-retry-notice";
import { useContactsFailedSync } from "@/contacts-core/src/use-contacts-failed-sync";
import { useContactsPendingSync } from "@/contacts-core/src/use-contacts-pending-sync";
import { useContactsSidebarModel } from "@/contacts-core/src/use-contacts-sidebar-model";
import { getContactsSyncRunner } from "@/lib/offline/contacts/contacts-hybrid-operations";
import { useContactsAppleContactsSource } from "@/contacts-core/src/use-contacts-apple-contacts-source";
import { resolveContactsOfflineUsername } from "@/lib/offline/core/offline-session";
import "@/contacts-core/src/contacts-workspace.css";

export function ContactsWorkspace({
  data,
  session,
  labels,
  operations,
  listLoading: incomingListLoading = false,
  listRefreshing: incomingListRefreshing = false,
  mutationsLocked = false,
  pendingContactCount,
  partialCardIds,
  onRefreshList,
  onLogout,
  className,
  initialView,
  initialContactId,
  onViewChange,
  onContactChange,
}: ContactsWorkspaceProps) {
  const {
    L,
    cards,
    active,
    activeId,
    view,
    viewLabel,
    visibleCards,
    selectedIds,
    selectionMode,
    searchQuery,
    searchInputRef,
    workspaceLayoutRef,
    listLoading,
    listRefreshing,
    isTouch,
    createMode,
    editDraft,
    displayName,
    canCreateContact,
    canImportVcf,
    canCreateGroup,
    canEdit,
    activeIsPartial,
    canMoveActiveContact,
    canSaveCreate,
    writableMoveBooks,
    confirmDialog,
    groupRenameDialog,
    createGroupDialog,
    setCreateGroupDialog,
    createGroup,
    selectedGroup,
    selectionBar,
    selectionBarButtons,
    isItemDragging,
    itemDragHandlers,
    sidebarDropZoneProps,
    addMembersToGroup,
    addActiveGroupTag,
    removeActiveGroupTag,
    moveActiveContactToAddressBook,
    hiddenAddressBookIds,
    toggleAddressBookVisibility,
    handleSelect,
    enterSelectionFor,
    closeMobileDetail,
    selectView,
    setSearchQuery,
    createContact,
    handleImportVcf,
    importFiles,
    importDialogOpen,
    importDialogBusy,
    importDialogError,
    importDialogProgress,
    closeImportDialog,
    submitImportDialog,
    dropImportActive,
    setDropImportActive,
    fileInputRef,
    addPhone,
    addEmail,
    addAddress,
    addUrl,
    cancelEdit,
    saveEdit,
    deleteActive,
    downloadActive,
    updateEditDraft,
    updatePhone,
    updateEmail,
    updatePhoneContext,
    updateEmailContext,
    updateAddress,
    updateAddressContext,
    removePhone,
    removeEmail,
    removeAddress,
    updateUrl,
    updateUrlContext,
    removeUrl,
    contactGroups,
    addressBooks,
    renameGroup,
    deleteGroup,
    openDeleteConfirm,
    removeFromGroup,
    setGroupRenameDialog,
  } = useContactsController({
    data,
    labels,
    listLoading: incomingListLoading,
    listRefreshing: incomingListRefreshing,
    mutationsLocked,
    partialCardIds,
    operations,
    onRefreshList,
    offlineUsername: resolveContactsOfflineUsername(session.user.username),
    initialView,
    initialContactId,
    onViewChange,
    onContactChange,
  });

  const offlineUsername = resolveContactsOfflineUsername(session.user.username);
  const appleContacts = useContactsAppleContactsSource(session.user.username);
  const pendingCardIds = useContactsPendingSync(offlineUsername, data.cards.length);
  const failedSyncCount = useContactsFailedSync(offlineUsername, data.cards.length);
  const importRecord = useLocalImportStatus(offlineUsername);
  const [notSyncedOnly, setNotSyncedOnly] = useState(false);
  const shownCards = useMemo(
    () =>
      notSyncedOnly ? visibleCards.filter((card) => pendingCardIds.has(card.id)) : visibleCards,
    [notSyncedOnly, visibleCards, pendingCardIds],
  );

  const handleRetrySync = useCallback(async () => {
    if (!offlineUsername) return;
    await getContactsSyncRunner(offlineUsername)
      .flush()
      .finally(() => onRefreshList?.());
  }, [offlineUsername, onRefreshList]);

  const syncNotice = useSyncRetryNotice({
    id: "sync:contacts",
    active: failedSyncCount > 0,
    title: L.syncFailedNotice,
    retryLabel: L.retrySync,
    onRetry: handleRetrySync,
  });

  const bookMutations = useContactsAddressBookMutations({
    labels: L,
    operations,
    addressBooks,
    view,
    selectView,
  });
  const {
    books,
    addressBookDialog,
    setAddressBookDialog,
    openEditAddressBookDialog,
    patchShareWith,
    hideSharedAddressBook,
  } = bookMutations;

  // The address books the Project filter hides stay out of the sidebar (#818), and a view of one closes.
  const projectHiddenAddressBookIds = useContactsProjectHiddenIds(addressBooks);
  useLeaveProjectHiddenView(
    view,
    projectHiddenAddressBookIds,
    selectedGroup ? firstEnabledAddressBookId(selectedGroup.addressBookIds) : undefined,
    selectView,
  );
  const sidebarBooks = useMemo(
    () => books.filter((book) => !projectHiddenAddressBookIds.has(book.id)),
    [books, projectHiddenAddressBookIds],
  );
  const { primarySidebarItems, ownedAddressBooks, sharedAddressBooks } = useContactsSidebarModel({
    labels: L,
    view,
    addressBooks: sidebarBooks,
    selectView,
  });

  // Groups get their own section, in name order; each icon wears its book's colour.
  const sidebarGroups = useMemo(() => {
    const listedBookIds = new Set(
      [...ownedAddressBooks, ...sharedAddressBooks].map((book) => book.id),
    );
    return contactGroups
      .filter((group) => {
        const bookId = firstEnabledAddressBookId(group.addressBookIds);
        return !bookId || listedBookIds.has(bookId);
      })
      .sort((a, b) =>
        contactDisplayName(a).localeCompare(contactDisplayName(b), undefined, {
          sensitivity: "base",
        }),
      );
  }, [contactGroups, ownedAddressBooks, sharedAddressBooks]);

  const groupRows = {
    canEditGroup: (group: (typeof contactGroups)[number]) =>
      canWriteContactGroup(group, addressBooks, Boolean(operations)),
    onEdit: (group: (typeof contactGroups)[number]) =>
      setGroupRenameDialog({
        groupId: group.id,
        name: contactDisplayName(group),
      }),
    dropZoneProps: (groupId: string) => {
      const group = contactGroups.find((card) => card.id === groupId);
      return sidebarDropZoneProps(
        contactsGroupViewKey(groupId),
        (ids) => addMembersToGroup(groupId, ids),
        (ids) =>
          Boolean(group) &&
          ids.every((id) => {
            const card = cards.find((row) => row.id === id);
            return Boolean(card && contactAndGroupShareAddressBook(card, group));
          }),
      );
    },
  };

  const editingGroup = groupRenameDialog
    ? contactGroups.find((card) => card.id === groupRenameDialog.groupId)
    : undefined;
  const canDeleteEditingGroup = canWriteContactGroup(
    editingGroup,
    addressBooks,
    Boolean(operations),
  );

  const online = useSyncExternalStore(subscribeBrowserOnline, getConnectivitySnapshot, () => true);
  const searchSharePrincipals = useCallback(
    async (query: string) => searchCollectionSharePrincipals(query, session.user.username),
    [session.user.username],
  );

  // The viewer's own Teams, loaded when a share dialog opens; a failed load stays unknown.
  const sharing = Boolean(addressBookDialog?.mayShare);
  const [ownTeams, setOwnTeams] = useState<readonly unknown[] | undefined>(undefined);
  useEffect(() => {
    if (!sharing || !online) return;
    let live = true;
    void loadCalendarDirectoryGroups().then((teams) => {
      if (live && teams) setOwnTeams(teams);
    });
    return () => {
      live = false;
    };
  }, [sharing, online]);

  const browserTitleContext = active && selectedIds.length <= 1 ? displayName : viewLabel;
  useDocumentTitle(browserTitleContext);

  const groupTagsModel = useMemo(
    () =>
      contactDetailGroupTags({
        card: active,
        createMode,
        groups: contactGroups,
        allCards: cards,
        addressBooks,
        hasOperations: Boolean(operations),
        canCreateGroup,
      }),
    [active, addressBooks, canCreateGroup, cards, contactGroups, createMode, operations],
  );
  const groupTags = useMemo(() => {
    if (!groupTagsModel.show) return undefined;
    return {
      assigned: groupTagsModel.assigned,
      suggestions: groupTagsModel.suggestions,
      readonly: groupTagsModel.readonly,
      allowCreate: groupTagsModel.allowCreate,
      onAdd: addActiveGroupTag,
      onRemove: removeActiveGroupTag,
    };
  }, [addActiveGroupTag, groupTagsModel, removeActiveGroupTag]);

  return (
    <>
      <WorkspaceApp
        ref={workspaceLayoutRef}
        initialDetailOpenMobile={Boolean(initialContactId)}
        workspaceRoot={{
          className: cn("contacts-workspace note-detail-desk", className),
        }}
        sidebar={(c) => (
          <TooltipProvider delayDuration={0}>
            <AppSidebar
              settingsAppId="contacts"
              open={c.sidebarOpen}
              onCloseMobile={c.closeSidebar}
              footer={<WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />}
              primaryButton={
                <ContactsNewMenu
                  labels={L}
                  disabled={!canCreateContact}
                  onCreateContact={() => {
                    createContact();
                    dismissSidebarOverlay(c.closeSidebar);
                  }}
                  onCreateGroup={canCreateGroup ? () => setCreateGroupDialog(true) : undefined}
                  onImportVcf={canImportVcf ? () => fileInputRef.current?.click() : undefined}
                />
              }
            >
              <SidebarSection items={primarySidebarItems} />
              {ownedAddressBooks.length > 0 ? (
                <SidebarSection title={L.sectionAddressBooks}>
                  <ContactsSidebarBookRows
                    books={ownedAddressBooks}
                    view={view}
                    editLabel={L.editAddressBook}
                    viewOnlyLabel={L.viewOnly}
                    personalLabel={L.personalAddressBook}
                    hiddenAddressBookIds={hiddenAddressBookIds}
                    onToggleVisibility={toggleAddressBookVisibility}
                    onSelect={(bookId) => selectView(contactsBookViewKey(bookId))}
                    onEdit={openEditAddressBookDialog}
                  />
                </SidebarSection>
              ) : null}
              {sharedAddressBooks.length > 0 ? (
                <SidebarSection title={L.sidebarSharedWithMe}>
                  <ContactsSidebarBookRows
                    books={sharedAddressBooks}
                    view={view}
                    editLabel={L.editAddressBook}
                    viewOnlyLabel={L.viewOnly}
                    personalLabel={L.personalAddressBook}
                    hiddenAddressBookIds={hiddenAddressBookIds}
                    onToggleVisibility={toggleAddressBookVisibility}
                    onSelect={(bookId) => selectView(contactsBookViewKey(bookId))}
                    onEdit={openEditAddressBookDialog}
                  />
                </SidebarSection>
              ) : null}
              {sidebarGroups.length > 0 ? (
                <SidebarSection title={L.sectionGroups}>
                  <ContactsSidebarGroupRows
                    groups={sidebarGroups}
                    view={view}
                    editLabel={L.renameGroup}
                    canEditGroup={groupRows.canEditGroup}
                    onSelect={(groupId) => selectView(contactsGroupViewKey(groupId))}
                    onEdit={groupRows.onEdit}
                    dropZoneProps={groupRows.dropZoneProps}
                  />
                </SidebarSection>
              ) : null}
            </AppSidebar>
          </TooltipProvider>
        )}
        list={(c) => {
          const panel = ContactsListPanel({
            L,
            sidebarOpen: c.sidebarOpen,
            onToggleSidebar: c.toggleSidebar,
            viewLabel,
            view,
            selectedGroupId: selectedGroup?.id ?? null,
            selectedIds,
            selectionMode: selectionMode || selectedIds.length > 1,
            listLoading,
            listRefreshing,
            visibleCards: shownCards,
            importControls: (
              <>
                {importRecord && (importRecord.phase !== "done" || pendingCardIds.size > 0) ? (
                  <ContactsImportChip record={importRecord} online={online} />
                ) : null}
                {pendingCardIds.size > 0 || notSyncedOnly ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={notSyncedOnly ? "default" : "outline"}
                    aria-pressed={notSyncedOnly}
                    data-testid="not-synced-filter"
                    onClick={() => setNotSyncedOnly((on) => !on)}
                  >
                    Not synced yet
                  </Button>
                ) : null}
              </>
            ),
            downloadTotal: contactsDownloadTotal(
              view,
              searchQuery,
              hiddenAddressBookIds,
              data.cards,
              pendingContactCount,
            ),
            searchQuery,
            setSearchQuery,
            searchInputRef,
            isTouch,
            activeId,
            isItemDragging,
            handleSelect,
            enterSelectionFor,
            itemDragHandlers,
            onSwipeDelete: (id) => openDeleteConfirm([id]),
            onSwipeRemoveFromGroup: (id) => removeFromGroup([id]),
            selectionBar,
            onRefreshList,
            pendingCardIds,
            addressBooks,
          });

          return {
            ...panel,
            listTop: <NoticeBar label={L.noticeBarLabel} notices={[syncNotice]} />,
            dropZone: canImportVcf
              ? {
                  active: dropImportActive,
                  overlay: <FileDropOverlay>{L.dropImportHint}</FileDropOverlay>,
                  onDragOver: (event) => {
                    if (!event.dataTransfer.types.includes("Files")) return;
                    event.preventDefault();
                    setDropImportActive(true);
                  },
                  onDragLeave: (event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDropImportActive(false);
                    }
                  },
                  onDrop: (event) => {
                    if (!event.dataTransfer.types.includes("Files")) return;
                    event.preventDefault();
                    setDropImportActive(false);
                    void handleImportVcf(event.dataTransfer.files);
                  },
                }
              : undefined,
          };
        }}
        actionBar={(_c) =>
          selectedIds.length > 1 ? null : (
            <ContactsDetailActionBar
              labels={L}
              createMode={createMode}
              canSaveCreate={canSaveCreate}
              closeMobileDetail={closeMobileDetail}
              backLabel={viewLabel}
              onDelete={deleteActive}
              onDownload={downloadActive}
              onSave={saveEdit}
              onCancel={cancelEdit}
            />
          )
        }
        detail={() => {
          if (selectedIds.length > 1) {
            return (
              <MultiSelectionView
                count={selectedIds.length}
                label="Multiple selection"
                title={(count) => `${count} ${count === 1 ? "contact" : "contacts"} selected`}
                actions={selectionBarButtons}
              />
            );
          }
          if (!active && !createMode) return null;
          return (
            <ContactsDetailView
              labels={L}
              card={active}
              createMode={createMode}
              readOnly={!canEdit}
              detailsNotice={
                activeIsPartial ? (online ? L.detailsLoading : L.detailsOffline) : undefined
              }
              editDraft={editDraft}
              displayName={displayName}
              groupTags={groupTags}
              eyebrow={
                active && !createMode ? (
                  <ContactsDetailAddressBookSelect
                    card={active}
                    labels={L}
                    addressBooks={addressBooks}
                    writableBooks={writableMoveBooks}
                    canMove={canMoveActiveContact}
                    onMove={moveActiveContactToAddressBook}
                  />
                ) : undefined
              }
              onDraftChange={updateEditDraft}
              onUpdatePhone={updatePhone}
              onUpdateEmail={updateEmail}
              onUpdatePhoneContext={updatePhoneContext}
              onUpdateEmailContext={updateEmailContext}
              onUpdateAddress={updateAddress}
              onUpdateAddressContext={updateAddressContext}
              onUpdateUrl={updateUrl}
              onUpdateUrlContext={updateUrlContext}
              onRemoveUrl={removeUrl}
              onRemovePhone={removePhone}
              onRemoveEmail={removeEmail}
              onRemoveAddress={removeAddress}
              onAddPhone={addPhone}
              onAddEmail={addEmail}
              onAddAddress={addAddress}
              onAddUrl={addUrl}
            />
          );
        }}
      />

      <input
        ref={fileInputRef}
        type="file"
        accept={VCF_FILE_ACCEPT}
        multiple
        className="hidden"
        aria-label={L.importVcf}
        onChange={(event) => {
          void handleImportVcf(event.target.files);
          event.target.value = "";
        }}
      />

      {importFiles ? (
        <ContactsImportDialog
          open={importDialogOpen}
          files={importFiles}
          books={addressBooks}
          view={view}
          labels={contactsImportDialogLabelsFrom(L)}
          busy={importDialogBusy}
          error={importDialogError}
          progress={importDialogProgress}
          onClose={closeImportDialog}
          onImport={submitImportDialog}
        />
      ) : null}

      {confirmDialog}

      <ContactsEditGroupDialog
        open={groupRenameDialog !== null}
        name={groupRenameDialog?.name ?? ""}
        addressBookIds={editingGroup?.addressBookIds}
        books={addressBooks}
        labels={contactsEditGroupDialogLabelsFrom(L)}
        canDelete={canDeleteEditingGroup}
        onClose={() => setGroupRenameDialog(null)}
        onConfirm={(newName) => {
          if (!groupRenameDialog) return;
          renameGroup(groupRenameDialog.groupId, newName);
          setGroupRenameDialog(null);
        }}
        onDelete={
          canDeleteEditingGroup
            ? () => {
                if (!groupRenameDialog) return;
                const groupId = groupRenameDialog.groupId;
                setGroupRenameDialog(null);
                deleteGroup(groupId);
              }
            : undefined
        }
      />

      <ContactsCreateGroupDialog
        open={createGroupDialog}
        books={writableGroupAddressBooks(addressBooks)}
        view={view}
        labels={contactsCreateGroupDialogLabelsFrom(L)}
        onClose={() => setCreateGroupDialog(false)}
        onConfirm={(name, addressBookId) => {
          createGroup(name, addressBookId);
          setCreateGroupDialog(false);
        }}
      />

      <ContactsAddressBookDialog
        dialog={addressBookDialog}
        labels={contactsAddressBookDialogLabelsFrom(L)}
        appleContacts={appleContacts}
        onClose={() => setAddressBookDialog(null)}
        share={
          addressBookDialog?.mayShare
            ? {
                online,
                noTeam: viewerHasNoTeam(ownTeams),
                onSearchPrincipals: searchSharePrincipals,
                onPatchShareWith: patchShareWith,
              }
            : undefined
        }
        onRemoveShared={
          addressBookDialog?.isSharee
            ? () => {
                void hideSharedAddressBook(addressBookDialog.bookId);
              }
            : undefined
        }
      />
    </>
  );
}
