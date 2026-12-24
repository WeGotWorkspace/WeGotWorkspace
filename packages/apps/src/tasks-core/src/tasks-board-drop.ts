import type { TasksBoardPlacement } from "@/tasks-core/src/tasks-board-model";

/** A card's vertical extent, in any one coordinate space. */
export type BoardCardBox = { id: string; top: number; bottom: number };

/** Half the gap between cards: the line sits in the middle of it. */
const HALF_GAP = 5;

/**
 * Where a card dropped at height `y` lands among the column's other cards, the way
 * Trello and Linear decide it: before the first card whose middle is below the pointer,
 * else last. Every height maps to one slot, so there is no dead zone in the gaps between
 * cards (a per-card edge hit test leaves them to the column and jumps to the end) and the
 * slot only changes when the pointer crosses a card's middle.
 *
 * `lineY` is where to draw the line, in the same space as the boxes; null for an empty column.
 */
export function dropPlacementAt(
  cards: readonly BoardCardBox[],
  y: number,
): { placement: TasksBoardPlacement; lineY: number | null } {
  const index = cards.findIndex((card) => y < (card.top + card.bottom) / 2);
  const before = index < 0 ? undefined : cards[index];
  if (before) {
    const previous = cards[index - 1];
    return {
      placement: { targetTaskId: before.id, edge: "top" },
      lineY: previous ? (previous.bottom + before.top) / 2 : before.top - HALF_GAP,
    };
  }
  const last = cards[cards.length - 1];
  return { placement: null, lineY: last ? last.bottom + HALF_GAP : null };
}
