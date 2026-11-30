import { useMemo } from "react";
import { DocsCollabReviewPanel } from "@/docs-core/src/collab/docs-collab-review/docs-collab-review-panel";
import { mergeDocsLabels, type DocsUILabels } from "@/docs-core/src/docs-labels";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";
import type { SheetsComments } from "@/sheets-core/src/comments/use-sheets-comments";

const NO_SUGGESTIONS: never[] = [];

/**
 * The Docs review panel with comments only: the same cards, composer, reactions and
 * Open/Resolved filter. Each card quotes its cell (`prijs3`) and is ordered by cell.
 */
export function SheetsCommentsPanel({
  comments,
  threads,
  draft,
  activeThreadId,
  onSelectThread,
  onClose,
  labels,
}: {
  comments: SheetsComments;
  /** The threads with their cell's current name and place (`anchorText`, `anchorFrom`). */
  threads: DocsCommentThread[];
  draft: DocsCommentThread | null;
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onClose: () => void;
  labels: SheetsLabels;
}) {
  const panelLabels = useMemo(
    () =>
      mergeDocsLabels({
        reviewSidebarTitle: labels.commentsTitle,
        reviewCloseSidebar: labels.commentsClose,
        reviewEmpty: labels.commentsEmpty,
        reviewEmptyResolved: labels.commentsEmptyResolved,
        reviewCountOne: labels.commentsCountOne,
        reviewCountMany: labels.commentsCountMany,
        reviewFilterAria: labels.commentsFilterAria,
      } as Partial<Record<keyof DocsUILabels, unknown>> as Partial<DocsUILabels>),
    [labels],
  );

  return (
    <DocsCollabReviewPanel
      editor={null}
      onCloseMobile={onClose}
      labels={panelLabels}
      threads={threads}
      draftThread={draft}
      suggestions={NO_SUGGESTIONS}
      currentUserId={comments.currentUser.id}
      activeThreadId={activeThreadId}
      activeChangeId={null}
      canMutateComments={comments.canComment}
      canReviewSuggestions={false}
      onSelectThread={onSelectThread}
      onAddReply={comments.addReply}
      onToggleReaction={comments.toggleReaction}
      onResolveThread={comments.resolveThread}
      onCancelDraft={comments.cancelDraft}
      onSelectSuggestion={() => {}}
      onAcceptSuggestion={() => {}}
      onRejectSuggestion={() => {}}
      onAddSuggestionReply={() => {}}
      onToggleSuggestionReaction={() => {}}
    />
  );
}
