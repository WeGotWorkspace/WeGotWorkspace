import { Mail, PenSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { CollectionState } from "@/collection-state/src/collection-state";
import { MultiSelectionView } from "@/multi-selection-view/src/multi-selection-view";
import { TagSidebarSection } from "@/tag/src/tag-sidebar-section";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { SidebarSegmentedNewMenu } from "@/sidebar-segmented-new-menu/src/sidebar-segmented-new-menu";
import { TooltipProvider } from "@/ui/tooltip";
import { ActionBar } from "@/action-bar/src/action-bar";
import { WorkspaceApp } from "@/workspace-app/src/workspace-app";
import { dismissSidebarOverlay } from "@/workspace-shell/src/sidebar-breakpoint";
import { WorkspaceSidebarAccountFooter } from "@/workspace-shell/src/workspace-app-layout";
import { useDocumentTitle } from "@/lib/document-title";
import { cn } from "@/lib/utils";
import type { DropdownMenuItemProps } from "@/menu-dropdown/src/dropdown-menu";
import { MailComposeDialog } from "@/mail-core/src/mail-compose-dialog";
import { MailDetailActionBar } from "@/mail-core/src/mail-detail-action-bar";
import { MailMoveDialog } from "@/mail-core/src/mail-move-dialog";
import { MailInlineReply } from "@/mail-core/src/mail-inline-reply";
import { MailListPanel } from "@/mail-core/src/mail-list-panel";
import { useMailSidebarModel } from "@/mail-core/src/mail-sidebar-model";
import { MailThreadView } from "@/mail-core/src/mail-thread-view";
import type { MailWorkspaceProps } from "@/mail-core/src/mail-workspace-props";
import { useMailController } from "@/mail-core/src/use-mail-controller";
import {
  MAIL_VIEW_ALL_INBOXES,
  MAIL_VIEW_SNOOZED,
  MAIL_VIEW_STARRED,
  viewMailboxId,
} from "@/mail-core/src/mail-views";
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
  if (data.accounts.length === 0 && props.data.accounts.length > 0) {
    return <MailWorkspaceFilteredOut session={props.session} onLogout={props.onLogout} />;
  }
  return <MailWorkspaceScoped {...props} data={data} hiddenMailboxIds={hiddenMailboxIds} />;
}

/** The filter keeps no mailbox: the shell stays, so the Team/Project filter can be changed. */
function MailWorkspaceFilteredOut({
  session,
  onLogout,
}: Pick<MailWorkspaceProps, "session" | "onLogout">) {
  return (
    <TooltipProvider delayDuration={300}>
      <WorkspaceApp
        workspaceRoot={{ className: "mail-workspace note-detail-desk" }}
        sidebar={(c) => (
          <AppSidebar
            appSwitchSubtitle=""
            open={c.sidebarOpen}
            onCloseMobile={c.closeSidebar}
            footer={<WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />}
          >
            {null}
          </AppSidebar>
        )}
        list={() => ({
          header: null,
          listContent: null,
          hasItems: false,
          emptyLabel: "",
        })}
        detail={() => null}
        main={() => (
          <CollectionState icon={<Mail className="size-12" />}>
            The Team/Project filter keeps no mailbox. Pick another Team or Personal to see your
            mail.
          </CollectionState>
        )}
      />
    </TooltipProvider>
  );
}

function MailWorkspaceScoped({
  data,
  session,
  labels,
  operations,
  listLoading = false,
  now,
  onLogout,
  className,
  initialView,
  initialThreadId,
  onViewChange,
  onThreadChange,
  hiddenMailboxIds,
}: MailWorkspaceProps & { hiddenMailboxIds: ReadonlySet<string> }) {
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
    const id = viewMailboxId(view);
    if (id !== null && hiddenMailboxIds.has(id)) setView(MAIL_VIEW_ALL_INBOXES);
  }, [view, hiddenMailboxIds, setView]);

  const openDraft = composer.compose?.draft;
  const { changeDraft } = composer;
  useEffect(() => {
    if (!openDraft || data.accounts.length === 0) return;
    if (data.accounts.some((account) => account.id === openDraft.accountId)) return;
    changeDraft({ ...openDraft, accountId: data.accounts[0].id });
  }, [openDraft, data.accounts, changeDraft]);

  // A filter that keeps no mailbox unmounts this; what was typed is kept as a draft.
  const closeComposeRef = useRef(composer.closeCompose);
  closeComposeRef.current = composer.closeCompose;
  const composeOpenRef = useRef(false);
  composeOpenRef.current = Boolean(composer.compose);
  useEffect(
    () => () => {
      if (composeOpenRef.current) closeComposeRef.current();
    },
    [],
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

  const activeRole = active
    ? (shell.mailboxes.find((mailbox) => mailbox.id === active.mailboxId)?.role ?? undefined)
    : undefined;
  const showAccount =
    view === MAIL_VIEW_ALL_INBOXES ||
    view === MAIL_VIEW_STARRED ||
    view === MAIL_VIEW_SNOOZED ||
    searching;

  const multi = selectedIds.length > 1;
  const showDetail = !multi && active !== null;
  const inlineDraft =
    composer.compose && composer.compose.placement === "inline" ? composer.compose : null;
  const dialogDraft =
    composer.compose && composer.compose.placement === "dialog" ? composer.compose : null;

  useDocumentTitle(showDetail && active ? active.subject || L.noSubject : viewLabel);

  const composeMenuItems: DropdownMenuItemProps[] =
    data.accounts.length > 1
      ? data.accounts.map((account) => ({
          id: `compose-${account.id}`,
          label: account.name,
          description: account.address,
          icon: <PenSquare aria-hidden />,
          onClick: () => composer.openNew(account.id),
        }))
      : [];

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
        sidebar={(c) => (
          <AppSidebar
            appSwitchSubtitle={L.appName}
            open={c.sidebarOpen}
            onCloseMobile={c.closeSidebar}
            footer={<WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />}
            primaryButton={
              <SidebarSegmentedNewMenu
                mainLabel={L.compose}
                menuLabel={L.composeMenu}
                icon={<PenSquare />}
                onMainAction={() => {
                  composer.openNew();
                  dismissSidebarOverlay(c.closeSidebar);
                }}
                items={composeMenuItems}
              />
            }
          >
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
                title={
                  section.account.kind === "personal" ? L.sectionPersonal : section.account.name
                }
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
          </AppSidebar>
        )}
        list={(c) =>
          MailListPanel({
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
            onToggleFilter: (key) => shell.setFilters((prev) => ({ ...prev, [key]: !prev[key] })),
            onSetThreaded: shell.setThreaded,
            searchQuery: shell.searchQuery,
            setSearchQuery: shell.setSearchQuery,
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
          })
        }
        actionBar={(c) =>
          showDetail && active ? (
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
              availableTags={shell.allTags}
              onTagAdd={(tag) => {
                if (!active.tags.includes(tag)) mutations.toggleTag([active.id], tag);
              }}
              onTagRemove={(tag) => {
                if (active.tags.includes(tag)) mutations.toggleTag([active.id], tag);
              }}
              replySlot={
                inlineDraft ? (
                  <MailInlineReply
                    key={inlineDraft.sessionKey}
                    draft={inlineDraft.draft}
                    saveState={inlineDraft.saveState}
                    accounts={data.accounts}
                    contacts={data.contacts}
                    L={L}
                    now={nowDate}
                    onChange={composer.changeDraft}
                    onDiscard={composer.discard}
                    onPopOut={composer.popOut}
                    onSend={composer.send}
                  />
                ) : undefined
              }
            />
          );
        }}
      />
      <MailComposeDialog
        key={dialogDraft?.sessionKey ?? "closed"}
        draft={dialogDraft?.draft ?? null}
        saveState={dialogDraft?.saveState}
        accounts={data.accounts}
        contacts={data.contacts}
        L={L}
        now={nowDate}
        onChange={composer.changeDraft}
        onClose={composer.closeCompose}
        onDiscard={composer.discard}
        onSend={composer.send}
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
      {mutations.confirmDialog}
    </TooltipProvider>
  );
}
