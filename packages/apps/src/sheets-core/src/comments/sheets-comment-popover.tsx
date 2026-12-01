import { useMemo } from "react";
import { DocsCommentsThreadCard } from "@/docs-core/src/collab/docs-comments/docs-comments-thread-card";
import { ReviewPopoverFrame } from "@/docs-core/src/collab/docs-collab-review/review-popover-frame";
import { mergeDraftThreadWithOpenThreads } from "@/text-editor-core/docs-collab/docs-comments/docs-comments-utils";
import { sheetsReviewLabels } from "@/sheets-core/src/comments/sheets-review-labels";
import type { SheetsCommentCells } from "@/sheets-core/src/comments/use-sheets-comment-cells";
import type { SheetsComments } from "@/sheets-core/src/comments/use-sheets-comments";
import type { SheetsLabels } from "@/sheets-core/src/sheets-labels";

export type SheetsCommentPopoverProps = {
  /** The thread to show: one per cell, so the cell's own. */
  threadId: string;
  comments: SheetsComments;
  cells: SheetsCommentCells;
  labels: SheetsLabels;
  onClose: () => void;
};

/**
 * A cell's comment as a popover on the cell, as in Docs: the same card, with the reply
 * field and reactions. Anchored to the cell's element in the grid.
 */
export function SheetsCommentPopover({
  threadId,
  comments,
  cells,
  labels,
  onClose,
}: SheetsCommentPopoverProps) {
  const reviewLabels = useMemo(() => sheetsReviewLabels(labels), [labels]);
  const thread = useMemo(
    () =>
      mergeDraftThreadWithOpenThreads(cells.threads, cells.draft).find(
        (item) => item.id === threadId,
      ),
    [cells.draft, cells.threads, threadId],
  );
  const at = cells.placed.get(threadId);

  const cellSelector = at ? `.sheets-workspace__paper [id$="-cell-${at.r}-${at.c}"]` : null;
  // Measured on demand, so a scroll or a re-rendered grid never leaves a stale rect.
  const anchorRef = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          (cellSelector ? document.querySelector(cellSelector) : null)?.getBoundingClientRect() ??
          new DOMRect(),
      },
    }),
    [cellSelector],
  );

  // No placed cell, or its row is scrolled out of the grid: an empty rect is not a position.
  if (!thread || !cellSelector || !document.querySelector(cellSelector)) return null;
  const isDraft = thread.messages.length === 0;

  return (
    <ReviewPopoverFrame
      anchorRef={anchorRef}
      ariaLabel={labels.commentsTitle}
      onDismiss={onClose}
      // A dot retargets the popover; its own click opens or closes it.
      retargets={(target) => Boolean(target.closest(".review-marker-dot"))}
      // The cell menu hands focus back to the grid as it closes: that must not close this.
      ignoreFocusOutside
      kind="comment"
      draft={isDraft}
    >
      <DocsCommentsThreadCard
        thread={thread}
        labels={reviewLabels}
        currentUserId={comments.currentUser.id}
        active
        canMutate={comments.canComment && !thread.resolved}
        onSelect={() => {}}
        onAddReply={(body) => comments.addReply(thread.id, body)}
        onToggleReaction={(emoji) => comments.toggleReaction(thread.id, emoji)}
        onResolve={() => {
          comments.resolveThread(thread.id);
          onClose();
        }}
        onCancelDraft={
          isDraft
            ? () => {
                comments.cancelDraft();
                onClose();
              }
            : undefined
        }
      />
    </ReviewPopoverFrame>
  );
}
