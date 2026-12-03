import { useCallback } from "react";

export type UseDocsCollabReviewActivationInput = {
  viewSource: boolean;
  openReview: () => void;
  clearActiveThread: () => void;
  clearActiveSuggestion: () => void;
  activateThreadFromMark: (threadId: string, clickPos?: number) => void;
  activateSuggestionFromMark: (changeId: string) => void;
};

/**
 * What a click on a comment or suggestion mark does: open the review, drop the other
 * kind's active item, and activate this one. Nothing in source view, which has no marks.
 */
export function useDocsCollabReviewActivation({
  viewSource,
  openReview,
  clearActiveThread,
  clearActiveSuggestion,
  activateThreadFromMark,
  activateSuggestionFromMark,
}: UseDocsCollabReviewActivationInput) {
  const onCommentActivated = useCallback(
    (commentId: string, clickPos: number) => {
      if (viewSource) return;
      openReview();
      clearActiveSuggestion();
      activateThreadFromMark(commentId, clickPos);
    },
    [activateThreadFromMark, clearActiveSuggestion, openReview, viewSource],
  );

  const onSuggestionActivated = useCallback(
    (changeId: string) => {
      if (viewSource) return;
      openReview();
      clearActiveThread();
      activateSuggestionFromMark(changeId);
    },
    [activateSuggestionFromMark, clearActiveThread, openReview, viewSource],
  );

  return { onCommentActivated, onSuggestionActivated };
}
