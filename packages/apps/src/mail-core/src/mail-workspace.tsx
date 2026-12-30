import { mailAccountLabel } from "@/mail-core/src/mail-sidebar-accounts";
import type { MailListFilters } from "@/mail-core/src/mail-list-model";
import { FolderPlus, Mail, PenSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { CollectionState } from "@/collection-state/src/collection-state";
import { MultiSelectionView } from "@/multi-selection-view/src/multi-selection-view";
import { TagSidebarSection } from "@/tag/src/tag-sidebar-section";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { SidebarSegmentedNewMenu } from "@/sidebar-segmented-new-menu/src/sidebar-segmented-new-menu";
import { TooltipProvider } from "@/ui/tooltip";
import { ActionBar } from "@/action-bar/src/action-bar";
import { ViewHeader } from "@/view-header/src/view-header";
import { WorkspaceApp } from "@/workspace-app/src/workspace-app";
import { dismissSidebarOverlay } from "@/workspace-shell/src/sidebar-breakpoint";
import { WorkspaceSidebarAccountFooter } from "@/workspace-shell/src/workspace-app-layout";
import { useDocumentTitle } from "@/lib/document-title";
import { cn } from "@/lib/utils";
import type { DropdownMenuItemProps } from "@/menu-dropdown/src/dropdown-menu";
import { MailComposeWindow } from "@/mail-core/src/mail-compose-dialog";
import { MailDetailActionBar } from "@/mail-core/src/mail-detail-action-bar";
import { MailMoveDialog } from "@/mail-core/src/mail-move-dialog";
import { MailListPanel } from "@/mail-core/src/mail-list-panel";
import { useMailSidebarModel } from "@/mail-core/src/mail-sidebar-model";
import { MailThreadView } from "@/mail-core/src/mail-thread-view";
import type { MailWorkspaceProps } from "@/mail-core/src/mail-workspace-props";
import { useMailController } from "@/mail-core/src/use-mail-controller";
import {
  isUnifiedView,
  MAIL_VIEW_ALL_INBOXES,
  mailboxView,
  viewMailboxId,
} from "@/mail-core/src/mail-views";
import { MailNewFolderDialog } from "@/mail-core/src/mail-new-folder-dialog";
import { useMailSaveToDrive } from "@/mail-core/src/use-mail-save-to-drive";
import { useMailProjectScope } from "@/mail-core/src/use-mail-project-scope";
import "@/note-detail-view/src/note-detail-desk.css";
import "@/mail-core/src/mail-workspace.css";

/**
 * The mail client: sidebar (views, accounts, tags), conversation list, and the open
 * conversation with its actions, plus compose. A Collection shell like Notes.
 */
export function MailWorkspace(props: MailWorkspaceProps) {
  const data = useMailProjectScope(props.data);
  // Mailboxes the filter hid, so a view on one can tell "hidden" from "not loaded yet".
  const hiddenMailboxIds = useMemo(() => {
    const kept = new Set(data.mailboxes.map((mailbox) => mailbox.id));
    return new Set(props.data.mailboxes.filter((box) => !kept.has(box.id)).map((box) => box.id));
  }, [data.mailboxes, props.data.mailboxes]);
  // The filter keeps no mailbox. The workspace stays mounted so the open view survives.
  const filteredOut = data.accounts.length === 0 && props.data.accounts.length > 0;
  return (
    <MailWorkspaceScoped
      {...props}
      data={data}
      hiddenMailboxIds={hiddenMailboxIds}
      filteredOut={filteredOut}
    />
  );
}

const FILTERED_OUT_LABEL =
  "The Team/Project filter keeps no mailbox. Pick another Team or Personal to see your mail.";

function MailWorkspaceScoped({
  data,
  session,
  labels,
  operations,
  drive,
  listLoading = false,
  now,
  onLogout,
  className,
  initialView,
  initialThreadId,
  onViewChange,
  onThreadChange,
  hiddenMailboxIds,
  filteredOut,
}: MailWorkspaceProps & { hiddenMailboxIds: ReadonlySet<string>; filteredOut: boolean }) {
  const { shell, list, mutations, composer, selectView } = useMailController({
    data,
    session,
    labels,
    operations,
    now,
    initialView,
    initialThreadId,
    onViewChange,
    onThreadChange,
  });
  const { L, view, viewLabel, visibleThreads, searching, nowDate } = shell;
  const { setView } = shell;

  // A mailbox view the filter hid falls back to All inboxes. A mailbox that is only not loaded
  // yet is not hidden, so a reload keeps its view.
  useEffect(() => {
    // With no mailbox kept, the view stays as it is for when the filter keeps one again.
    if (filteredOut) return;
    const id = viewMailboxId(view);
    if (id !== null && hiddenMailboxIds.has(id)) setView(MAIL_VIEW_ALL_INBOXES);
  }, [view, hiddenMailboxIds, setView, filteredOut]);

  const openAccountId = composer.compose?.accountId;
  const { changeDraft, composeStore } = composer;
  useEffect(() => {
    const openDraft = composeStore.current?.draft;
    if (!openDraft || data.accounts.length === 0) return;
    if (data.accounts.some((account) => account.id === openDraft.accountId)) return;
    changeDraft({ ...openDraft, accountId: data.accounts[0].id });
  }, [openAccountId, composeStore, data.accounts, changeDraft]);

  // A filter that keeps no mailbox has nothing to send from; what was typed is kept as a draft.
  const composeOpen = Boolean(composer.compose);
  const { closeCompose } = composer;
  useEffect(() => {
    if (filteredOut && composeOpen) closeCompose();
  }, [filteredOut, composeOpen, closeCompose]);

  // A folder view may hold more mail than the device keeps: scrolling to its end asks for it.
  const olderMailboxId = searching ? null : viewMailboxId(view);
  const loadOlder = useMemo(
    () =>
      olderMailboxId && operations?.loadOlder
        ? () => operations.loadOlder!(olderMailboxId)
        : undefined,
    [olderMailboxId, operations],
  );
  const { active, activeId, selectedIds } = list;

  const moveThreads = mutations.moveIds
    ? shell.threads.filter((thread) => mutations.moveIds?.includes(thread.id))
    : [];
  const moveCurrent = moveThreads[0]
    ? (shell.mailboxes.find((mailbox) => mailbox.id === moveThreads[0].mailboxId) ?? null)
    : null;

  const sidebar = useMailSidebarModel({
    L,
    accounts: data.accounts,
    mailboxes: shell.mailboxes,
    tags: shell.allTags,
    threads: shell.threads,
    view,
    now: nowDate,
    selectView,
    dropZoneProps: list.sidebarDropZoneProps,
    moveToMailbox: mutations.moveToMailbox,
  });

  const saveToDrive = useMailSaveToDrive({
    L,
    accounts: data.accounts,
    operations,
    drive,
    username: session.user.username ?? "",
  });

  const activeRole = active
    ? (shell.mailboxes.find((mailbox) => mailbox.id === active.mailboxId)?.role ?? undefined)
    : undefined;
  const showAccount = isUnifiedView(view) || searching;

  const multi = selectedIds.length > 1;
  const showDetail = !multi && active !== null;

  useDocumentTitle(showDetail && active ? active.subject || L.noSubject : viewLabel);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const viewAccountId =
    shell.mailboxes.find((mailbox) => mailbox.id === viewMailboxId(view))?.accountId ?? null;
  // The sidebar's fixed parts are made once: a click in the list or sidebar re-renders the
  // workspace, and these would otherwise render again with it.
  const { openNew } = composer;
  const { setFilters } = shell;
  const closeSidebarRef = useRef<() => void>(() => {});
  const composeMenuItems = useMemo<DropdownMenuItemProps[]>(
    () => [
      ...(data.accounts.length > 1
        ? data.accounts.map((account) => ({
            id: `compose-${account.id}`,
            label: account.name,
            description: account.address,
            icon: <PenSquare aria-hidden />,
            onClick: () => openNew(account.id),
          }))
        : []),
      ...(data.accounts.length > 0
        ? [
            {
              id: "new-folder",
              label: L.newFolderMenu,
              icon: <FolderPlus aria-hidden />,
              onClick: () => setNewFolderOpen(true),
            },
          ]
        : []),
    ],
    [data.accounts, L.newFolderMenu, openNew],
  );
  const newMenu = useMemo(
    () =>
      filteredOut ? undefined : (
        <SidebarSegmentedNewMenu
          mainLabel={L.compose}
          menuLabel={L.composeMenu}
          icon={<PenSquare />}
          onMainAction={() => {
            openNew();
            dismissSidebarOverlay(closeSidebarRef.current);
          }}
          items={composeMenuItems}
        />
      ),
    [filteredOut, L.compose, L.composeMenu, openNew, composeMenuItems],
  );
  const sidebarFooter = useMemo(
    () => <WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />,
    [session, onLogout],
  );
  const onToggleFilter = useCallback(
    (key: keyof MailListFilters) => setFilters((prev) => ({ ...prev, [key]: !prev[key] })),
    [setFilters],
  );

  const answerActive = useCallback(
    (mode: "reply" | "replyAll" | "forward", messageId?: string) => {
      if (!active) return;
      composer.openAnswer(
        mode,
        active,
        messageId ? active.messages.find((message) => message.id === messageId) : undefined,
      );
    },
    [active, composer],
  );

  return (
    <TooltipProvider delayDuration={300}>
      <WorkspaceApp
        ref={shell.workspaceLayoutRef}
        initialDetailOpenMobile={Boolean(initialThreadId)}
        detailScrollResetKey={showDetail && active ? active.id : ""}
        // The suite detail desk (Notes, Tasks, Contacts): empty state placement, action bar inset.
        workspaceRoot={{ className: cn("mail-workspace note-detail-desk", className) }}
        sidebar={(c) => {
          closeSidebarRef.current = c.closeSidebar;
          return (
            <AppSidebar
              settingsAppId="mail"
              appSwitchSubtitle={L.appName}
              open={c.sidebarOpen}
              onCloseMobile={c.closeSidebar}
              footer={sidebarFooter}
              primaryButton={newMenu}
            >
              {filteredOut ? null : (
                <>
                  <SidebarSection
                    items={sidebar.primaryItems.map((item) => ({
                      ...item,
                      onClick: () => {
                        item.onClick?.();
                        dismissSidebarOverlay(c.closeSidebar);
                      },
                    }))}
                  />
                  {sidebar.accountSections.map((section) => (
                    <SidebarSection
                      key={section.account.id}
                      title={mailAccountLabel(section.account, L)}
                      collapsed={section.collapsed}
                      onToggleCollapsed={section.onToggleCollapsed}
                      items={section.items.map((item) => ({
                        ...item,
                        onClick: () => {
                          item.onClick?.();
                          dismissSidebarOverlay(c.closeSidebar);
                        },
                      }))}
                    />
                  ))}
                  <TagSidebarSection
                    title={L.sectionTags}
                    tags={sidebar.tagEntries.map((entry) => ({
                      ...entry,
                      onSelect: () => {
                        entry.onSelect();
                        dismissSidebarOverlay(c.closeSidebar);
                      },
                    }))}
                  />
                </>
              )}
            </AppSidebar>
          );
        }}
        list={(c) =>
          filteredOut
            ? {
                header: (
                  <ViewHeader
                    sidebarOpen={c.sidebarOpen}
                    onToggleSidebar={c.toggleSidebar}
                    title={viewLabel}
                  />
                ),
                listContent: null,
                hasItems: false,
                emptyLabel: FILTERED_OUT_LABEL,
                emptyIcon: <Mail className="size-12" />,
              }
            : MailListPanel({
                L,
                sidebarOpen: c.sidebarOpen,
                onToggleSidebar: c.toggleSidebar,
                viewLabel,
                threads: visibleThreads,
                accounts: data.accounts,
                myEmails: shell.myEmails,
                showAccount,
                searching,
                listLoading,
                filters: shell.filters,
                threaded: shell.threaded,
                onToggleFilter,
                onSetThreaded: shell.setThreaded,
                searchQuery: shell.searchQuery,
                setSearchQuery: shell.setSearchQuery,
                searchScope: shell.searchScope,
                setSearchScope: shell.setSearchScope,
                searchInputRef: shell.searchInputRef,
                selectedIds,
                selectionMode: list.selectionMode,
                activeId,
                isTouch: list.isTouch,
                isItemDragging: list.isItemDragging,
                handleSelect: list.handleSelect,
                enterSelectionFor: list.enterSelectionFor,
                itemDragHandlers: list.itemDragHandlers,
                toggleStar: mutations.toggleStar,
                archive: mutations.archive,
                selectionBar: mutations.selectionBar,
                loadOlder,
              })
        }
        actionBar={(c) =>
          filteredOut ? (
            c.detailOpenMobile ? (
              <ActionBar onBack={() => c.closeMobileDetail()} backLabel={viewLabel} />
            ) : null
          ) : showDetail && active ? (
            <MailDetailActionBar
              thread={active}
              role={activeRole}
              L={L}
              now={nowDate}
              backLabel={viewLabel}
              onBack={list.closeMobileDetail}
              onReply={() => answerActive("reply")}
              onReplyAll={() => answerActive("replyAll")}
              onForward={() => answerActive("forward")}
              onArchive={() => mutations.archive([active.id])}
              onMoveToInbox={() => mutations.moveToInbox([active.id])}
              onMoveTo={() => mutations.openMoveDialog([active.id])}
              onDelete={() => mutations.deleteThreads([active.id])}
              onToggleStar={() => mutations.toggleStar(active.id)}
              onToggleRead={() => mutations.toggleRead([active.id])}
              onSpam={() => mutations.markSpam([active.id])}
              onNotSpam={() => mutations.notSpam([active.id])}
              onSnooze={(until) => mutations.snooze([active.id], until)}
            />
          ) : c.detailOpenMobile ? (
            <ActionBar onBack={list.closeMobileDetail} backLabel={viewLabel} />
          ) : null
        }
        detail={() => {
          if (filteredOut) {
            return (
              <CollectionState icon={<Mail className="size-12" />}>
                {FILTERED_OUT_LABEL}
              </CollectionState>
            );
          }
          if (multi) {
            return (
              <MultiSelectionView
                count={selectedIds.length}
                label={L.selectionLabel}
                title={L.selectionTitle}
                actions={mutations.selectionBarButtons}
              />
            );
          }
          if (!showDetail || !active) {
            return (
              <CollectionState icon={<Mail className="size-12" />}>{L.emptyDetail}</CollectionState>
            );
          }
          return (
            <MailThreadView
              key={active.id}
              thread={active}
              L={L}
              myEmails={shell.myEmails}
              now={nowDate}
              onReply={(id) => answerActive("reply", id)}
              onReplyAll={(id) => answerActive("replyAll", id)}
              onForward={(id) => answerActive("forward", id)}
              onEditDraft={() => composer.editDraft(active)}
              onDownload={
                operations?.downloadAttachment
                  ? (id) => {
                      void operations
                        .downloadAttachment?.(id)
                        .catch(() => shell.showMutationError());
                    }
                  : undefined
              }
              imageSenders={operations?.imageSenders}
              inlineImageUrl={operations?.inlineImageUrl}
              attachmentMenu={saveToDrive.attachmentMenuFor?.(active.accountId)}
              availableTags={shell.allTags}
              onTagAdd={(tag) => {
                if (!active.tags.includes(tag)) mutations.toggleTag([active.id], tag);
              }}
              onTagRemove={(tag) => {
                if (active.tags.includes(tag)) mutations.toggleTag([active.id], tag);
              }}
            />
          );
        }}
      />
      <MailComposeWindow
        store={composer.composeStore}
        accounts={data.accounts}
        signatures={shell.signatures}
        signatureRenames={shell.signatureRenames}
        contacts={data.contacts}
        L={L}
        now={nowDate}
        onChange={composer.changeDraft}
        onClose={composer.closeCompose}
        onDiscard={composer.discard}
        onSend={composer.send}
        onSaveDraft={composer.saveDraftAndClose}
      />
      {moveThreads.length > 0 && moveCurrent ? (
        <MailMoveDialog
          open
          L={L}
          mailboxes={shell.mailboxes.filter(
            (mailbox) => mailbox.accountId === moveCurrent.accountId,
          )}
          accountName={
            data.accounts.find((account) => account.id === moveCurrent.accountId)?.name ?? ""
          }
          current={moveCurrent}
          onCreateFolder={(parentId, name) =>
            shell.createMailbox(moveCurrent.accountId, parentId, name)
          }
          count={moveThreads.length}
          onClose={mutations.closeMoveDialog}
          onMove={(mailbox) =>
            mutations.moveToMailbox(
              moveThreads.map((thread) => thread.id),
              mailbox,
            )
          }
        />
      ) : null}
      <MailNewFolderDialog
        open={newFolderOpen}
        onOpenChange={setNewFolderOpen}
        L={L}
        accounts={data.accounts}
        defaultAccountId={viewAccountId}
        onCreate={async (accountId, name) => {
          const created = await shell.createMailbox(accountId, null, name);
          if (created) selectView(mailboxView(created.id));
          return created;
        }}
      />
      {mutations.confirmDialog}
      {saveToDrive.picker}
    </TooltipProvider>
  );
}
