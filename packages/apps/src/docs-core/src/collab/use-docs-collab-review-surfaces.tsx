import { useMemo, type ReactNode } from "react";
import { SidePanel } from "@/sidebar-panel/src/side-panel";
import { DocsCollabReviewMarkers } from "./docs-collab-review/docs-collab-review-markers";
import { DocsCollabReviewPopover } from "./docs-collab-review/docs-collab-review-popover";
import {
  DocsCollabReviewPanel,
  type DocsCollabReviewPanelProps,
} from "./docs-collab-review/docs-collab-review-panel";

export type DocsCollabReviewSurfacesInput = Omit<
  DocsCollabReviewPanelProps,
  "onCloseMobile" | "showCloseButton"
> & {
  /** False until the collab session exists — neither surface renders before that. */
  active: boolean;
  open: boolean;
  /** Narrow viewports host the panel in a drawer instead of the layout sidebar. */
  useDrawer: boolean;
  onClose: () => void;
  /** Popovers on the passage (and margin dots) in place of the panel and drawer. */
  popovers: boolean;
  /** Source view has no marks to point at: no popover, no dots. */
  viewSource: boolean;
  onOpenComment: (threadId: string, pos: number) => void;
  onOpenSuggestion: (changeId: string) => void;
};

export type DocsCollabReviewSurfaces = {
  /** The review panel (`SidePanel`: docked, or a drawer on narrow viewports), or null with popovers. */
  panel: ReactNode;
  /** The popover on the active comment or suggestion, or null. */
  popover: ReactNode;
  /** The margin dots, or null. */
  markers: ReactNode;
};

/**
 * Builds the Docs review surfaces — the side panel (docked or drawer), the popover and
 * the margin dots — from one set of review props. Memoised per field so a
 * keystroke in the editor does not re-render the review tree.
 */
export function useDocsCollabReviewSurfaces(
  input: DocsCollabReviewSurfacesInput,
): DocsCollabReviewSurfaces {
  const {
    active,
    open,
    useDrawer,
    onClose,
    popovers,
    viewSource,
    onOpenComment,
    onOpenSuggestion,
    editor,
    labels,
    threads,
    draftThread,
    suggestions,
    archivedSuggestions,
    currentUserId,
    activeThreadId,
    activeChangeId,
    canMutateComments,
    canReviewSuggestions,
    onSelectThread,
    onAddReply,
    onToggleReaction,
    onResolveThread,
    onCancelDraft,
    onSelectSuggestion,
    onAcceptSuggestion,
    onRejectSuggestion,
    onAddSuggestionReply,
    onToggleSuggestionReaction,
  } = input;

  const content = useMemo(
    () => (
      <DocsCollabReviewPanel
        editor={editor}
        onCloseMobile={onClose}
        showCloseButton
        labels={labels}
        threads={threads}
        draftThread={draftThread}
        suggestions={suggestions}
        archivedSuggestions={archivedSuggestions}
        currentUserId={currentUserId}
        activeThreadId={activeThreadId}
        activeChangeId={activeChangeId}
        canMutateComments={canMutateComments}
        canReviewSuggestions={canReviewSuggestions}
        onSelectThread={onSelectThread}
        onAddReply={onAddReply}
        onToggleReaction={onToggleReaction}
        onResolveThread={onResolveThread}
        onCancelDraft={onCancelDraft}
        onSelectSuggestion={onSelectSuggestion}
        onAcceptSuggestion={onAcceptSuggestion}
        onRejectSuggestion={onRejectSuggestion}
        onAddSuggestionReply={onAddSuggestionReply}
        onToggleSuggestionReaction={onToggleSuggestionReaction}
      />
    ),
    [
      activeChangeId,
      activeThreadId,
      archivedSuggestions,
      canMutateComments,
      canReviewSuggestions,
      currentUserId,
      draftThread,
      editor,
      labels,
      onAcceptSuggestion,
      onAddReply,
      onAddSuggestionReply,
      onCancelDraft,
      onClose,
      onRejectSuggestion,
      onResolveThread,
      onSelectSuggestion,
      onSelectThread,
      onToggleReaction,
      onToggleSuggestionReaction,
      suggestions,
      threads,
    ],
  );

  const panel = useMemo(
    () =>
      active && !popovers ? (
        <SidePanel
          open={open}
          onClose={onClose}
          title={labels.reviewSidebarTitle}
          drawer={useDrawer}
          className="docs-workspace__review-panel"
          drawerClassName="docs-collab-review-panel-drawer"
          drawerContentClassName="docs-collab-review-panel-drawer__body"
        >
          {content}
        </SidePanel>
      ) : null,
    [active, content, labels.reviewSidebarTitle, onClose, open, popovers, useDrawer],
  );

  const showOverlays = active && popovers && !viewSource;
  const popover = showOverlays ? (
    <DocsCollabReviewPopover
      editor={editor}
      labels={labels}
      threads={threads}
      draftThread={draftThread}
      suggestions={suggestions}
      currentUserId={currentUserId}
      activeThreadId={activeThreadId}
      activeChangeId={activeChangeId}
      canMutateComments={canMutateComments}
      canReviewSuggestions={canReviewSuggestions}
      onDismiss={onClose}
      onSelectThread={onSelectThread}
      onAddReply={onAddReply}
      onToggleReaction={onToggleReaction}
      onResolveThread={onResolveThread}
      onCancelDraft={onCancelDraft}
      onSelectSuggestion={onSelectSuggestion}
      onAcceptSuggestion={onAcceptSuggestion}
      onRejectSuggestion={onRejectSuggestion}
      onAddSuggestionReply={onAddSuggestionReply}
      onToggleSuggestionReaction={onToggleSuggestionReaction}
    />
  ) : null;
  const markers = showOverlays ? (
    <DocsCollabReviewMarkers
      editor={editor}
      labels={labels}
      threads={threads}
      suggestions={suggestions}
      activeThreadId={activeThreadId}
      activeChangeId={activeChangeId}
      onOpenComment={onOpenComment}
      onOpenSuggestion={onOpenSuggestion}
    />
  ) : null;

  return { panel, popover, markers };
}
