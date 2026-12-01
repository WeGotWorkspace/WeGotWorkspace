import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { docsLabels } from "@/docs-core/src/docs-labels";
import {
  type DocsCollabUiPermissions,
  resolveDocsCollabFormatBarMode,
  resolveDocsCollabPermissions,
} from "@/docs-core/src/docs-collab-permissions";
import { docsEditorFormatFromFileName } from "@/lib/files/docs-editor-format";
import { DocsFilePreview } from "@/docs-core/src/docs-file-preview";
import { DocsHeaderActions } from "@/docs-core/src/docs-header-actions";
import { DocsOpening } from "@/docs-core/src/docs-opening";
import { useDocsPageSetup } from "@/lib/use-docs-page-setup";
import { WorkspaceSidebarAccountFooter } from "@/workspace-shell/src/workspace-app-layout";
import { formatDocLastEdited } from "@/docs-core/src/docs-last-edited";
import { DocsOutlineSidebar } from "@/docs-core/src/docs-outline-sidebar";
import { focusOutlineHeading, parseMarkdownOutline } from "@/docs-core/src/docs-outline";
import { DocsStatsTags } from "@/docs-core/src/docs-stats-tags";
import { useDocsPageCount } from "@/docs-core/src/use-docs-page-count";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { cn } from "@/lib/utils";
import { useAppToast } from "@/hooks/use-app-toast";
import { useConnectivity } from "@/hooks/use-connectivity";
import { NoticeBar } from "@/notice-bar/src/notice-bar";
import { useSyncRetryNotice } from "@/notice-bar/src/use-sync-retry-notice";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import {
  isSaveFailureDocStatus,
  isToastDocStatus,
  isTransientDocStatus,
} from "@/text-editor-core/docs-collab/docs-collab-status";
import {
  shouldAutoOpenCommentsForDraft,
  shouldAutoOpenCommentsForThreads,
  useDocsCommentsLayout,
} from "@/text-editor-core/docs-collab/use-docs-comments-layout";
import { TooltipProvider } from "@/ui/tooltip";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { ViewHeader } from "@/view-header/src/view-header";
import {
  getAcceptedTextEditorContent,
  getTrackChangesMode,
} from "@/text-editor-core/src/text-editor-track-changes";
import { useDocsFormatBarConfig } from "@/docs-core/src/collab/docs-format-bar-config";
import { detailFooterLastEditedTag } from "@/workspace-shell/src/detail-footer-last-edited-tag";
import { isSidebarOverlayViewport } from "@/workspace-shell/src/sidebar-breakpoint";
import { WorkspaceDetailFooter } from "@/workspace-shell/src/workspace-detail-footer";
import { DocsCollabEditor } from "@/text-editor-core/docs-collab/docs-collab-editor";
import { notifyDocumentGone } from "@/lib/collab/docs-collab-utils";
import { DocsImagePickerDialog } from "./docs-image-picker-dialog";
import { useDocsImageInsert } from "./use-docs-image-insert";
import {
  DocsCollabSuggestControls,
  useDocsSuggestModeMenuItems,
} from "./docs-collab-suggest-controls";
import { docsCollabHeaderActions, docsCollabSourceToggle } from "./docs-collab-header-actions";
import { DocsFooterTools } from "@/docs-core/src/docs-footer-tools";
import { mergeCollabPresencePeers } from "@/text-editor-core/docs-collab/docs-collab-presence-peers";
import { DocsCollabTitleSuffix } from "./docs-collab-title-suffix";
import { DocsCollabStatusIndicator } from "./docs-collab-status-indicator";
import { useDocsCollabStatusIndicator } from "./use-docs-collab-status-indicator";
import { useDocsCollabReviewSurfaces } from "./use-docs-collab-review-surfaces";
import { DocsCollabReviewPopover } from "./docs-collab-review/docs-collab-review-popover";
import { DocsCollabReviewMarkers } from "./docs-collab-review/docs-collab-review-markers";
import type { DocsCollabWireOperations } from "@/text-editor-core/docs-collab/docs-collab-wire";
import { useDocsCollabAwarenessPresence } from "@/text-editor-core/docs-collab/use-docs-collab-awareness-presence";
import { useDocsComments } from "./use-docs-comments";
import { useDocsSuggestions } from "./use-docs-suggestions";
import { type DocsCollabUrls, useDocsCollab } from "@/text-editor-core/docs-collab/use-docs-collab";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { createDocsThreadsLiveClient } from "./docs-threads-live";
import { createDocsThreadsMemory } from "./docs-threads-memory";
import { docsThreadsPathFromRoom } from "./docs-threads-path";
import { useDocsThreadsSource } from "./use-docs-threads-source";
import { useDocsCollabFailedSync } from "./use-docs-collab-failed-sync";
import { useDocsCollabUserName } from "./use-docs-collab-user-name";
import { useDocsConflictResolution } from "./use-docs-conflict-resolution";
import { DocsConflictDialog } from "./docs-conflict-dialog";
import {
  useDocsExternalWritePrompt,
  useDocsExternalWriteRequest,
} from "@/text-editor-core/docs-collab/use-docs-external-write-prompt";
import { WorkspaceAppLayout } from "@/workspace-shell/src/workspace-app-layout";
import { useDocsDownload } from "@/docs-core/src/use-docs-download";
import { countWords, defaultTitleFromRoom } from "./docs-collab-workspace-utils";

import "@/docs-core/src/docs-workspace.css";
import "@/docs-core/src/collab/docs-collab-review/docs-collab-review-panel.css";

/** Spike switch: popovers on the passage instead of the review panel. */
const DOCS_REVIEW_POPOVERS = true;

export type DocsCollabWorkspaceProps = {
  /** When set (e.g. tests), skips the on-load `window.prompt`. */
  userName?: string;
  /** Optional document title shown in the header (defaults to together.md). */
  documentTitle?: string;
  /** Optional transport/doc endpoints for step-by-step backend migration testing. */
  urls?: DocsCollabUrls;
  /** Auth + RTC fetch for live API; defaults to offline mesh. */
  wire?: DocsCollabWireOperations;
  /** Logout handler for the sidebar user footer. */
  onLogout?: () => void;
  /** When set with {@link showShare}, renders Share in the docs header. */
  onShare?: () => void;
  shareLabel?: string;
  showShare?: boolean;
  /**
   * Share grant rights for this document. Omit for Storybook / full access.
   * Pass locked rights while at-path is still loading.
   */
  permissions?: DocsCollabUiPermissions;
  /** Live Drive operations for the image picker + upload (Chunk B/C). */
  driveOperations?: DriveAPIOperations;
  /** Signed-in Drive username for picker path mapping. */
  driveUsername?: string;
  /** Doc virtual path (`/users/…/file.md`) for `.attachments/{docFnId}/` uploads. */
  docApiPath?: string;
  /** Opens the rename dialog; the pencil next to the title shows only when set (and editable). */
  onRename?: () => void;
};

export function DocsCollabWorkspace({
  userName: userNameProp,
  documentTitle,
  urls,
  wire,
  onLogout,
  onShare,
  shareLabel,
  showShare = false,
  permissions,
  driveOperations,
  driveUsername,
  docApiPath,
  onRename,
}: DocsCollabWorkspaceProps = {}) {
  const { userName, promptDismissed } = useDocsCollabUserName(userNameProp);

  if (!userName) {
    return (
      <div className="docs-workspace flex min-h-screen items-center justify-center">
        <p className="docs-workspace__loading px-6 text-center">
          {promptDismissed ? "A display name is required to join." : "Loading…"}
        </p>
      </div>
    );
  }

  return (
    <DocsCollabWorkspaceInner
      userName={userName}
      documentTitle={documentTitle}
      urls={urls}
      wire={wire}
      onLogout={onLogout}
      onShare={onShare}
      shareLabel={shareLabel}
      showShare={showShare}
      permissions={permissions ?? resolveDocsCollabPermissions(undefined)}
      driveOperations={driveOperations}
      driveUsername={driveUsername}
      docApiPath={docApiPath}
      onRename={onRename}
    />
  );
}

function DocsCollabWorkspaceInner({
  userName,
  documentTitle,
  urls,
  wire,
  onLogout,
  onShare,
  shareLabel,
  showShare = false,
  permissions,
  driveOperations,
  driveUsername,
  docApiPath,
  onRename,
}: {
  userName: string;
  documentTitle?: string;
  urls?: DocsCollabUrls;
  wire?: DocsCollabWireOperations;
  onLogout?: () => void;
  onShare?: () => void;
  shareLabel?: string;
  showShare?: boolean;
  permissions: DocsCollabUiPermissions;
  driveOperations?: DriveAPIOperations;
  driveUsername?: string;
  docApiPath?: string;
  onRename?: () => void;
}) {
  const labels = docsLabels;
  const reportDocumentGoneRef = useRef<() => void>(() => undefined);
  const sessionUrls = useMemo(() => {
    if (!urls) return undefined;
    return {
      ...urls,
      onDocumentGone: () =>
        notifyDocumentGone(urls.onDocumentGone, () => reportDocumentGoneRef.current()),
    };
  }, [urls]);
  const formatBarMode = resolveDocsCollabFormatBarMode(permissions);
  const session = useMemo(
    () => ({
      ...mockWorkspaceSession,
      user: {
        ...mockWorkspaceSession.user,
        displayName: userName,
        username: userName.toLowerCase().replace(/\s+/g, "."),
      },
    }),
    [userName],
  );

  const externalWriteRequest = useDocsExternalWriteRequest(sessionUrls);
  const {
    session: collabSession,
    peers,
    connectingPeers,
    warningPeers,
    docStatus,
    lastSavedAt,
    pendingSync,
    failedSync,
    snapshotPreview,
    awaitingContent,
    saveNow,
    resolveExternalWrite,
    onMarkdownChange,
    registerMarkdownGetter,
  } = useDocsCollab({
    userName,
    username: driveUsername,
    autoJoin: true,
    urls: externalWriteRequest.urls,
    wire,
  });
  const showFailedSync = useDocsCollabFailedSync(urls?.room);
  const docPath = docsThreadsPathFromRoom(urls?.room);
  const liveThreads = Boolean(docPath) && wgwLiveApiEnabled();
  const threadsClient = useMemo(
    () =>
      liveThreads
        ? createDocsThreadsLiveClient()
        : createDocsThreadsMemory(docPath ?? "/docs/test-together.md", {
            id: session.user.username ?? session.user.displayName,
            name: session.user.displayName?.trim() || session.user.username || "User",
          }),
    [docPath, liveThreads, session.user.displayName, session.user.username],
  );
  const threadsSource = useDocsThreadsSource({
    client: threadsClient,
    path: docPath ?? "/docs/test-together.md",
    poll: liveThreads,
  });

  const syncNotice = useSyncRetryNotice({
    id: "sync:docs-document",
    active: showFailedSync,
    title: labels.syncFailedNotice,
    retryLabel: labels.retrySync,
    onRetry: saveNow,
  });
  const awarenessPresencePeers = useDocsCollabAwarenessPresence(collabSession?.awareness);
  const presencePeers = useMemo(
    () =>
      collabSession
        ? mergeCollabPresencePeers(awarenessPresencePeers, peers, collabSession.user.name)
        : [],
    [awarenessPresencePeers, collabSession, peers],
  );

  const [sidebarOpen, setSidebarOpen] = useState(() => !isSidebarOverlayViewport());
  const [reviewPanelOpenState, setReviewPanelOpen] = useState(false);
  const [viewSource, setViewSource] = useState(false);
  // Spike: comments and suggestions open as popovers on their passage. Marks stay
  // live without a panel toggle; flip to false for the old review panel.
  const reviewPopovers = DOCS_REVIEW_POPOVERS;
  const reviewPanelOpen = reviewPopovers ? !viewSource : reviewPanelOpenState;
  const [sourceClosedDialogOpen, setSourceClosedDialogOpen] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [markdown, setMarkdown] = useState("");
  const [activeOutlineIndex, setActiveOutlineIndex] = useState<number | null>(null);
  const resolvedDocumentTitle = documentTitle?.trim() || defaultTitleFromRoom(urls?.room);
  const editorFormat = docsEditorFormatFromFileName(resolvedDocumentTitle);
  const formatBarConfig = useDocsFormatBarConfig(
    editorFormat === "text" || formatBarMode === "hidden",
  );
  const showMarkdownOutline = resolvedDocumentTitle.toLowerCase().endsWith(".md");
  const imageInsertEnabled = permissions.editable && editorFormat !== "text";
  const resolvedDocApiPath = docApiPath ?? (urls?.room ? `/${urls.room}` : null);
  const pageSetup = useDocsPageSetup(resolvedDocApiPath);
  const pageCount = useDocsPageCount(editor, pageSetup.pageSetup.format !== "none");
  const download = useDocsDownload(
    editor,
    resolvedDocumentTitle,
    editorFormat,
    pageSetup.pageSetup,
    labels,
  );
  const pickerUsername = driveUsername?.trim() || session.user.username || "";
  const imageInsert = useDocsImageInsert({
    editor,
    docApiPath: resolvedDocApiPath,
    operations: driveOperations,
    enabled: imageInsertEnabled,
    insertErrorMessage: labels.insertImageError,
  });
  const { online } = useConnectivity();
  const { showSuccess, showError } = useAppToast();
  const commentsLayout = useDocsCommentsLayout();
  const useCommentsDrawer = commentsLayout === "drawer";
  const showPendingSyncIndicator = pendingSync && (!online || failedSync);
  const pendingSyncLabel = failedSync ? labels.pendingSyncFailed : labels.pendingSync;
  const footerDocStatus = docStatus && !isToastDocStatus(docStatus) ? docStatus : "";
  const statusIndicator = useDocsCollabStatusIndicator({
    docStatus: footerDocStatus,
    online,
    pendingSync,
    failedSync,
    unreachableCount: warningPeers.length,
  });

  const toastedDocStatusRef = useRef<string>("");
  useEffect(() => {
    if (!docStatus || !isToastDocStatus(docStatus)) {
      toastedDocStatusRef.current = "";
      return;
    }
    if (toastedDocStatusRef.current === docStatus) return;
    toastedDocStatusRef.current = docStatus;
    if (isTransientDocStatus(docStatus)) {
      showSuccess(docStatus);
      return;
    }
    if (isSaveFailureDocStatus(docStatus)) {
      showError(docStatus);
    }
  }, [docStatus, showError, showSuccess]);

  const comments = useDocsComments({
    ydoc: collabSession?.ydoc ?? null,
    editor,
    currentUser: {
      id: session.user.username ?? session.user.displayName,
      name: session.user.displayName?.trim() || session.user.username || "User",
    },
    commentsVisible: reviewPanelOpen,
    canMutateComments: permissions.canComment,
    docPath,
    threadsClient,
    threadsSource,
    pollThreads: liveThreads,
  });

  const {
    draftThread,
    selectionQualifiesForComment,
    threads: commentThreads,
    openThreads,
    activeThreadId,
    createThreadFromSelection,
    cancelDraft,
    clearActiveThread,
    activateThreadFromMark,
    selectThread,
    addReply,
    toggleReaction,
    resolveThread,
  } = comments;

  const {
    suggestions,
    archivedSuggestions,
    activeChangeId,
    selectSuggestion,
    clearActiveSuggestion,
    activateSuggestionFromMark,
    acceptSuggestion,
    rejectSuggestion,
    addReply: addSuggestionReply,
    toggleReaction: toggleSuggestionReaction,
  } = useDocsSuggestions(editor, {
    ydoc: collabSession?.ydoc ?? null,
    currentUser: {
      id: session.user.username ?? session.user.displayName,
      name: session.user.displayName?.trim() || session.user.username || "User",
    },
    docPath,
    threadsClient,
    threadsSource,
    pollThreads: liveThreads,
  });

  useEffect(() => {
    if (viewSource) return;
    if (shouldAutoOpenCommentsForDraft(draftThread)) {
      setReviewPanelOpen(true);
      return;
    }
    if (!shouldAutoOpenCommentsForThreads(commentsLayout)) return;
    if (openThreads.length > 0 || suggestions.length > 0) {
      setReviewPanelOpen(true);
    }
  }, [commentsLayout, draftThread, openThreads.length, suggestions.length, viewSource]);

  const handleReviewClose = useCallback(() => {
    cancelDraft();
    clearActiveThread();
    clearActiveSuggestion();
    setReviewPanelOpen(false);
  }, [cancelDraft, clearActiveSuggestion, clearActiveThread]);

  useEffect(() => {
    if (!viewSource) return;
    if (reviewPanelOpen || draftThread) {
      handleReviewClose();
    }
  }, [draftThread, handleReviewClose, reviewPanelOpen, viewSource]);

  const handleCommentActivated = useCallback(
    (commentId: string, clickPos: number) => {
      if (viewSource) return;
      setReviewPanelOpen(true);
      clearActiveSuggestion();
      activateThreadFromMark(commentId, clickPos);
    },
    [activateThreadFromMark, clearActiveSuggestion, viewSource],
  );

  const handleAddCommentFromSelection = useCallback(() => {
    if (viewSource || !collabSession || !permissions.canComment) return;
    setReviewPanelOpen(true);
    if (draftThread) {
      selectThread(draftThread.id);
      return;
    }
    if (selectionQualifiesForComment) {
      createThreadFromSelection();
    }
  }, [
    collabSession,
    createThreadFromSelection,
    draftThread,
    permissions.canComment,
    selectThread,
    selectionQualifiesForComment,
    viewSource,
  ]);

  const handleToggleReview = useCallback(() => {
    if (viewSource) return;
    if (reviewPanelOpen) {
      handleReviewClose();
      return;
    }
    setReviewPanelOpen(true);
  }, [handleReviewClose, reviewPanelOpen, viewSource]);

  const handleSuggestionActivated = useCallback(
    (changeId: string) => {
      if (viewSource) return;
      setReviewPanelOpen(true);
      clearActiveThread();
      activateSuggestionFromMark(changeId);
    },
    [activateSuggestionFromMark, clearActiveThread, viewSource],
  );

  const reviewItemCount = openThreads.length + suggestions.length;

  const { sidebar: reviewSidebar, drawer: reviewDrawer } = useDocsCollabReviewSurfaces({
    active: Boolean(collabSession) && !reviewPopovers,
    open: reviewPanelOpen,
    useDrawer: useCommentsDrawer,
    onClose: handleReviewClose,
    editor,
    labels,
    threads: commentThreads,
    draftThread,
    suggestions,
    archivedSuggestions,
    currentUserId: session.user.username,
    activeThreadId,
    activeChangeId,
    canMutateComments: permissions.canComment,
    canReviewSuggestions: permissions.canReview,
    onSelectThread: selectThread,
    onAddReply: addReply,
    onToggleReaction: toggleReaction,
    onResolveThread: resolveThread,
    onCancelDraft: cancelDraft,
    onSelectSuggestion: selectSuggestion,
    onAcceptSuggestion: acceptSuggestion,
    onRejectSuggestion: rejectSuggestion,
    onAddSuggestionReply: addSuggestionReply,
    onToggleSuggestionReaction: toggleSuggestionReaction,
  });

  const outline = useMemo(
    () => (showMarkdownOutline ? parseMarkdownOutline(markdown) : []),
    [markdown, showMarkdownOutline],
  );

  const handleMarkdownChange = useCallback(
    (getContent: () => string) => {
      onMarkdownChange(getContent);
      setMarkdown(getContent());
    },
    [onMarkdownChange],
  );

  useEffect(() => {
    if (!editor) return;

    const updateFromEditor = () => {
      setMarkdown(getAcceptedTextEditorContent(editor, editorFormat));
    };

    updateFromEditor();
    editor.on("transaction", updateFromEditor);
    return () => {
      editor.off("transaction", updateFromEditor);
    };
  }, [editor, editorFormat]);

  const handleEditorReady = useCallback(
    (nextEditor: Editor | null) => {
      setEditor(nextEditor);
      if (nextEditor) {
        const getContent = () => getAcceptedTextEditorContent(nextEditor, editorFormat);
        setMarkdown(getContent());
        registerMarkdownGetter(getContent);
      }
    },
    [editorFormat, registerMarkdownGetter],
  );

  const handleOutlineSelect = useCallback(
    (index: number) => {
      setActiveOutlineIndex(index);
      if (editor) focusOutlineHeading(editor, index);
    },
    [editor],
  );

  const wordCount = useMemo(() => countWords(markdown), [markdown]);
  const characterCount = markdown.length;
  const sourceLockedByCollab = Boolean(collabSession) && presencePeers.length > 0;

  const handleServerDocApplied = useCallback(() => {
    if (editor) {
      setMarkdown(getAcceptedTextEditorContent(editor, editorFormat));
    }
  }, [editor, editorFormat]);

  const conflict = useDocsConflictResolution({
    room: urls?.room,
    ydoc: collabSession?.ydoc ?? null,
    yjsUrl: urls?.yjsUrl,
    authToken: urls?.authToken,
    saveNow,
    onServerApplied: handleServerDocApplied,
  });
  const externalWrite = useDocsExternalWritePrompt({
    request: externalWriteRequest,
    ydoc: collabSession?.ydoc ?? null,
    resolveExternalWrite,
    onOutsideApplied: handleServerDocApplied,
  });
  useEffect(() => {
    reportDocumentGoneRef.current = conflict.reportDocumentGone;
  }, [conflict.reportDocumentGone]);
  const dialogLabels =
    conflict.mode === "gone"
      ? {
          conflictTitle: labels.documentGoneTitle,
          conflictDescription: () => labels.documentGoneDescription,
          conflictKeepMine: labels.documentGoneKeep,
          conflictUseServer: labels.documentGoneClose,
        }
      : labels;

  useEffect(() => {
    if (!sourceLockedByCollab || !viewSource) return;
    setViewSource(false);
    setSourceClosedDialogOpen(true);
  }, [sourceLockedByCollab, viewSource]);

  useEffect(() => {
    if (!viewSource || !editor) return;
    if (getTrackChangesMode(editor) !== "suggest") return;
    editor.commands.setEditMode();
  }, [editor, viewSource]);

  // Phones: Edit and Suggest sit in the ⋯ menu instead of the toggle button.
  const suggestModeMenuItems = useDocsSuggestModeMenuItems(editor, viewSource);

  const headerActionsInput = {
    labels,
    editor,
    viewSource,
    onToggleViewSource: () => setViewSource((on) => !on),
    sourceLockedByCollab,
    reviewPanelOpen,
    download: collabSession && !snapshotPreview ? download : undefined,
    share:
      showShare && onShare ? { label: shareLabel ?? labels.share, onClick: onShare } : undefined,
    review: reviewPopovers
      ? undefined
      : { itemCount: reviewItemCount, onToggle: handleToggleReview },
  };

  return (
    <TooltipProvider delayDuration={200}>
      <>
        <WorkspaceAppLayout
          className={cn("docs-workspace", "min-h-screen")}
          panel={reviewSidebar}
          sidebar={
            <AppSidebar
              settingsAppId="docs"
              open={sidebarOpen}
              onCloseMobile={() => setSidebarOpen(false)}
              appSwitchSubtitle="Docs"
              footer={
                <WorkspaceSidebarAccountFooter
                  session={session}
                  detailLine={session.user.username}
                  onLogout={onLogout}
                />
              }
            >
              <DocsOutlineSidebar
                labels={labels}
                items={outline}
                activeIndex={activeOutlineIndex}
                onSelect={handleOutlineSelect}
                showOutline={showMarkdownOutline}
              />
            </AppSidebar>
          }
          mainNotice={<NoticeBar label={labels.noticeBarLabel} notices={[syncNotice]} />}
          mainHeader={
            <ViewHeader
              title={resolvedDocumentTitle}
              sidebarOpen={sidebarOpen}
              onToggleSidebar={() => setSidebarOpen((open) => !open)}
              titleSuffix={
                <DocsCollabTitleSuffix
                  renameLabel={labels.rename}
                  onRename={permissions.editable ? onRename : undefined}
                  presence={
                    collabSession ? { peers: presencePeers, connectingPeers, warningPeers } : null
                  }
                />
              }
              actions={
                <DocsHeaderActions
                  trailing={
                    permissions.editable ? (
                      <DocsCollabSuggestControls editor={editor} disabled={viewSource} />
                    ) : undefined
                  }
                  trailingMenuItems={permissions.editable ? suggestModeMenuItems : undefined}
                  actions={docsCollabHeaderActions(headerActionsInput)}
                />
              }
            />
          }
          main={
            <div className="docs-workspace__editor">
              {collabSession && snapshotPreview ? (
                <DocsFilePreview fileName={resolvedDocumentTitle} content={snapshotPreview} />
              ) : collabSession && !awaitingContent ? (
                <DocsCollabEditor
                  ydoc={collabSession.ydoc}
                  awareness={collabSession.awareness}
                  user={collabSession.user}
                  trackChangesUserKey={`${driveUsername?.trim() || session.user.username || ""}:${urls?.room ?? ""}`}
                  format={editorFormat}
                  sheetFill
                  viewSource={viewSource}
                  editable={permissions.editable}
                  ariaLabel={labels.editor}
                  formattingDisabled={formatBarMode === "commentOnly"}
                  formatBar={formatBarConfig}
                  onContentChange={handleMarkdownChange}
                  onEditorReady={handleEditorReady}
                  onCommentActivated={handleCommentActivated}
                  onSuggestionActivated={handleSuggestionActivated}
                  onAddCommentFromSelection={handleAddCommentFromSelection}
                  canAddCommentFromSelection={
                    permissions.canComment && selectionQualifiesForComment
                  }
                  commentsOverlay={
                    reviewPopovers && !viewSource ? (
                      <DocsCollabReviewMarkers
                        editor={editor}
                        labels={labels}
                        threads={commentThreads}
                        suggestions={suggestions}
                        activeThreadId={activeThreadId}
                        activeChangeId={activeChangeId}
                        onOpenComment={handleCommentActivated}
                        onOpenSuggestion={handleSuggestionActivated}
                      />
                    ) : undefined
                  }
                  commentsDisabled={viewSource || !permissions.canComment}
                  commentsDisabledTitle={
                    viewSource
                      ? labels.commentsAddFromSelectionDisabledViewSource
                      : labels.commentsAddFromSelectionDisabledReadOnly
                  }
                  commentControlLabels={labels}
                  {...imageInsert.editorProps}
                  pageSetup={pageSetup.pageSetup}
                />
              ) : (
                <DocsOpening />
              )}
              <WorkspaceDetailFooter
                className="docs-workspace__stats-footer"
                start={
                  <DocsFooterTools
                    pageSetup={{ ...pageSetup, labels }}
                    source={
                      editorFormat === "text"
                        ? undefined
                        : docsCollabSourceToggle(headerActionsInput)
                    }
                  />
                }
                tags={
                  <>
                    <DocsStatsTags
                      wordCount={wordCount}
                      characterCount={characterCount}
                      statsWordsLabel={labels.statsWords}
                      statsCharactersLabel={labels.statsCharacters}
                      pageCount={pageCount}
                      statsPagesLabel={labels.statsPages}
                      statsMenuLabel={labels.statsMenu}
                    />
                    {detailFooterLastEditedTag({
                      lastEdited: formatDocLastEdited(lastSavedAt),
                      editedLabel: labels.editedLabel,
                      busy: showPendingSyncIndicator,
                      busyLabel: pendingSyncLabel,
                      sync: pendingSync ? "pending" : lastSavedAt ? "saved" : undefined,
                    })}
                  </>
                }
                end={<DocsCollabStatusIndicator indicator={statusIndicator} />}
              />
            </div>
          }
        />
        {reviewDrawer}
        {reviewPopovers && collabSession && !viewSource ? (
          <DocsCollabReviewPopover
            editor={editor}
            labels={labels}
            threads={commentThreads}
            draftThread={draftThread}
            suggestions={suggestions}
            currentUserId={session.user.username}
            activeThreadId={activeThreadId}
            activeChangeId={activeChangeId}
            canMutateComments={permissions.canComment}
            canReviewSuggestions={permissions.canReview}
            onDismiss={handleReviewClose}
            onSelectThread={selectThread}
            onAddReply={addReply}
            onToggleReaction={toggleReaction}
            onResolveThread={resolveThread}
            onCancelDraft={cancelDraft}
            onSelectSuggestion={selectSuggestion}
            onAcceptSuggestion={acceptSuggestion}
            onRejectSuggestion={rejectSuggestion}
            onAddSuggestionReply={addSuggestionReply}
            onToggleSuggestionReaction={toggleSuggestionReaction}
          />
        ) : null}
        <DocsImagePickerDialog
          open={imageInsert.pickerOpen}
          operations={driveOperations}
          currentUsername={pickerUsername}
          groupRoots={imageInsert.groupRoots}
          onClose={imageInsert.closePicker}
          onSelectFile={imageInsert.onSelectFile}
          onUploadFiles={imageInsert.onUploadFiles}
        />
        <DocsConflictDialog
          open={conflict.open}
          documentTitle={resolvedDocumentTitle}
          busy={conflict.busy}
          labels={dialogLabels}
          onKeepLocal={conflict.keepLocal}
          onUseServer={conflict.useServer}
          onOpenChange={conflict.setOpen}
        />
        <DocsConflictDialog
          open={externalWrite.open}
          documentTitle={resolvedDocumentTitle}
          busy={externalWrite.busy}
          keepLocalDisabled={externalWrite.keepLocalDisabled}
          labels={labels.externalWriteDialog}
          onKeepLocal={externalWrite.keepLocal}
          onUseServer={externalWrite.useOutside}
        />
        <AlertDialog open={sourceClosedDialogOpen} onOpenChange={setSourceClosedDialogOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Source view closed</AlertDialogTitle>
              <AlertDialogDescription>
                Another collaborator connected to this document, so source view was turned off.
                Source view is only available when you are the only editor in the room.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogAction onClick={() => setSourceClosedDialogOpen(false)}>
                Got it
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    </TooltipProvider>
  );
}
