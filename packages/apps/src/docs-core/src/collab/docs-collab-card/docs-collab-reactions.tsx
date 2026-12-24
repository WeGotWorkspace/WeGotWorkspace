import { useMemo } from "react";
import { ReactionAddPicker, ReactionChip } from "@/reaction-picker/src/reaction-chip";
import { ReactionNamesProvider } from "@/reaction-picker/src/reaction-names";
import {
  type DocsCommentAuthor,
  type DocsCommentReaction,
} from "@/text-editor-core/docs-collab/docs-comments-types";
import "./docs-collab-reactions.css";

export type DocsCollabReactionsProps = {
  reactions?: DocsCommentReaction[];
  currentUserId: string;
  onToggleReaction: (emoji: string) => void;
  className?: string;
  /** When false, keep existing chips visible but hide add/toggle. */
  canMutate?: boolean;
  /** Known authors used to resolve reaction userIds to display names. */
  authors?: DocsCommentAuthor[];
};

function userReacted(
  reactions: DocsCommentReaction[] | undefined,
  emoji: string,
  userId: string,
): boolean {
  return (
    reactions?.some((reaction) => reaction.emoji === emoji && reaction.userIds.includes(userId)) ??
    false
  );
}

function reactionUserIds(reactions: DocsCommentReaction[] | undefined, emoji: string): string[] {
  return reactions?.find((reaction) => reaction.emoji === emoji)?.userIds ?? [];
}

export function DocsCollabReactions({
  reactions,
  currentUserId,
  onToggleReaction,
  className,
  canMutate = true,
  authors,
}: DocsCollabReactionsProps) {
  const visibleReactions = useMemo(
    () =>
      reactions
        ?.filter((reaction) => reaction.userIds.length > 0)
        .map((reaction) => reaction.emoji) ?? [],
    [reactions],
  );

  const rootClassName = className ? `docs-collab-reactions ${className}` : "docs-collab-reactions";

  const people = useMemo(
    () => (authors ?? []).map((author) => ({ id: author.id, displayName: author.name })),
    [authors],
  );

  return (
    <ReactionNamesProvider people={people} selfId={currentUserId}>
      <div className={rootClassName} role="group" aria-label="Reactions">
        {visibleReactions.map((emoji) => (
          <ReactionChip
            key={emoji}
            emoji={emoji}
            reactors={reactionUserIds(reactions, emoji)}
            reacted={userReacted(reactions, emoji, currentUserId)}
            disabled={!canMutate}
            onClick={(event) => {
              event.stopPropagation();
              if (!canMutate) return;
              onToggleReaction(emoji);
            }}
          />
        ))}
        {canMutate ? (
          <ReactionAddPicker
            label="Add reaction"
            isPicked={(emoji) => userReacted(reactions, emoji, currentUserId)}
            onPick={onToggleReaction}
          />
        ) : null}
      </div>
    </ReactionNamesProvider>
  );
}
