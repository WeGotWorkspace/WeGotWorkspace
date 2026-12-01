import { useMemo } from "react";
import type { Editor } from "@tiptap/react";
import { Popover, PopoverAnchor, PopoverContent } from "@/ui/popover";
import type { DocsUILabels } from "@/docs-core/src/docs-labels";
import { escapeCommentIdForSelector } from "@/text-editor-core/src/text-editor-comment-commands";
import { escapeTrackChangeIdForSelector } from "@/text-editor-core/src/text-editor-track-changes";
import type { DocsCommentThread } from "@/text-editor-core/docs-collab/docs-comments-types";
import type { DocsSuggestionWithThread } from "@/text-editor-core/docs-collab/docs-suggestions-types";
import { mergeDraftThreadWithOpenThreads } from "@/text-editor-core/docs-collab/docs-comments/docs-comments-utils";
import { DocsCommentsThreadCard } from "../docs-comments/docs-comments-thread-card";
import { DocsSuggestionCard } from "../docs-suggestions/docs-suggestion-card";
import "./docs-collab-review-popover.css";

export type DocsCollabReviewPopoverProps = {
  editor: Editor | null;
  labels: DocsUILabels;
  threads: DocsCommentThread[];
  draftThread?: DocsCommentThread | null;
  suggestions: DocsSuggestionWithThread[];
  currentUserId: string;
  activeThreadId: string | null;
  activeChangeId: string | null;
  canMutateComments?: boolean;
  canReviewSuggestions?: boolean;
  /** Outside press / Escape: the workspace drops the draft and the active selection. */
  onDismiss: () => void;
  onSelectThread: (threadId: string) => void;
  onAddReply: (threadId: string, body: string) => void;
  onToggleReaction: (threadId: string, emoji: string) => void;
  onResolveThread: (threadId: string) => void;
  onCancelDraft?: () => void;
  onSelectSuggestion: (changeId: string) => void;
  onAcceptSuggestion: (changeId: string) => void;
  onRejectSuggestion: (changeId: string) => void;
  onAddSuggestionReply: (changeId: string, body: string) => void;
  onToggleSuggestionReaction: (changeId: string, emoji: string) => void;
};

type Measurable = { getBoundingClientRect: () => DOMRect };

/**
 * The passage a popover points at, measured on demand so a re-rendered mark or a
 * scroll never leaves a stale rect. Marks win; a draft has no mark yet, so it
 * falls back to the editor selection.
 */
function createAnchor(editor: Editor, selector: string | null): Measurable {
  return {
    getBoundingClientRect: () => {
      const marks = selector ? Array.from(editor.view.dom.querySelectorAll(selector)) : [];
      if (marks.length > 0) {
        const rects = marks.map((mark) => mark.getBoundingClientRect());
        const left = Math.min(...rects.map((r) => r.left));
        const top = Math.min(...rects.map((r) => r.top));
        const right = Math.max(...rects.map((r) => r.right));
        const bottom = Math.max(...rects.map((r) => r.bottom));
        return new DOMRect(left, top, right - left, bottom - top);
      }
      try {
        const { from, to } = editor.state.selection;
        const start = editor.view.coordsAtPos(from);
        const end = editor.view.coordsAtPos(to);
        const left = Math.min(start.left, end.left);
        const right = Math.max(start.right, end.right);
        return new DOMRect(left, start.top, Math.max(right - left, 1), end.bottom - start.top);
      } catch {
        return new DOMRect();
      }
    },
  };
}

/**
 * Spike: comments and suggestions as popovers on the passage they are about,
 * in place of the review panel. The same cards the panel lists, one at a time.
 */
export function DocsCollabReviewPopover({
  editor,
  labels,
  threads,
  draftThread = null,
  suggestions,
  currentUserId,
  activeThreadId,
  activeChangeId,
  canMutateComments = true,
  canReviewSuggestions = true,
  onDismiss,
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
}: DocsCollabReviewPopoverProps) {
  const suggestion = useMemo(
    () => (activeChangeId ? suggestions.find((s) => s.changeId === activeChangeId) : undefined),
    [activeChangeId, suggestions],
  );
  const thread = useMemo(() => {
    if (suggestion || !activeThreadId) return undefined;
    return mergeDraftThreadWithOpenThreads(threads, draftThread).find(
      (item) => item.id === activeThreadId,
    );
  }, [activeThreadId, draftThread, suggestion, threads]);

  const selector = suggestion
    ? `[data-change-id="${escapeTrackChangeIdForSelector(suggestion.changeId)}"]`
    : thread
      ? `[data-comment-id="${escapeCommentIdForSelector(thread.id)}"]`
      : null;

  const anchorRef = useMemo(
    () => ({ current: editor && (suggestion || thread) ? createAnchor(editor, selector) : null }),
    [editor, selector, suggestion, thread],
  );

  if (!editor || (!suggestion && !thread)) return null;

  const isDraft = thread != null && thread.messages.length === 0;
  const canMutateThread = canMutateComments && !thread?.resolved;
  const canMutateSuggestion = canMutateComments && !suggestion?.archived;
  const canReview = canReviewSuggestions && !suggestion?.archived;

  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverContent
        className="docs-collab-review-popover"
        side="bottom"
        align="start"
        sideOffset={10}
        collisionPadding={16}
        updatePositionStrategy="always"
        hideWhenDetached
        aria-label={suggestion ? labels.reviewSidebarTitle : labels.commentsSidebarTitle}
        // Pressing another mark retargets the popover; the mark's click does the switch,
        // so a dismiss here would close it just before.
        onInteractOutside={(event) => {
          const target = event.target;
          if (target instanceof Element && target.closest("[data-comment-id], [data-change-id]")) {
            event.preventDefault();
          }
        }}
        // Radix would focus the first button (Reject), whose tooltip then pops open at once.
        // The card focuses its own reply field; with none, focus stays where it was.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        data-kind={suggestion ? "suggestion" : "comment"}
        data-draft={isDraft ? "true" : "false"}
      >
        {suggestion ? (
          <DocsSuggestionCard
            suggestion={suggestion}
            labels={labels}
            currentUserId={currentUserId}
            active
            canMutate={canMutateSuggestion}
            canReview={canReview}
            onSelect={() => onSelectSuggestion(suggestion.changeId)}
            onAccept={() => canReview && onAcceptSuggestion(suggestion.changeId)}
            onReject={() => canReview && onRejectSuggestion(suggestion.changeId)}
            onAddReply={(body) => onAddSuggestionReply(suggestion.changeId, body)}
            onToggleReaction={(emoji) => onToggleSuggestionReaction(suggestion.changeId, emoji)}
          />
        ) : thread ? (
          <DocsCommentsThreadCard
            thread={thread}
            labels={labels}
            currentUserId={currentUserId}
            active
            canMutate={canMutateThread}
            onSelect={() => onSelectThread(thread.id)}
            onAddReply={(body) => onAddReply(thread.id, body)}
            onToggleReaction={(emoji) => onToggleReaction(thread.id, emoji)}
            onResolve={() => onResolveThread(thread.id)}
            onCancelDraft={isDraft ? onCancelDraft : undefined}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
