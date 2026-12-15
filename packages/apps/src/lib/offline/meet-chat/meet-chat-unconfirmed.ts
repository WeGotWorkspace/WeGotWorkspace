/**
 * Unconfirmed mesh previews (#2589, spec 5.3.1).
 *
 * A `channel-message` preview from the presence mesh is a hint: the server is
 * the only authority. A preview that creates a NEW row marks it `unconfirmed`
 * (internal; the UI shows it like any message). Rules:
 *
 * - A preview for an id that already has a row changes nothing.
 * - Any server write replaces the row without the mark (confirmed).
 * - Only a completed pull that STARTED AFTER the preview and does not list the
 *   id drops the row (`settleUnconfirmedChatMessages`). Event-based: there is
 *   no timer re-list; the one bounded fallback pull lives in
 *   `meet-chat-unconfirmed-fallback.ts`.
 */
import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { meetChatMessagesTable } from "@/lib/offline/meet-chat/meet-chat-schema";

let lastStamp = 0;

/**
 * Strictly increasing within this page, and never below the wall clock, so a
 * pull's `startedAt` (plain `Date.now()` at its start) is greater than a
 * preview stamp only when the pull really started later. A tie or a bumped
 * stamp errs on the side of keeping the row.
 */
export function unconfirmedStampNow(): number {
  lastStamp = Math.max(Date.now(), lastStamp + 1);
  return lastStamp;
}

/** Ids of rows a preview created in this UI channel that no pull has confirmed yet. */
export async function listUnconfirmedChatMessageIds(
  username: string,
  uiChannelId: string,
): Promise<string[]> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const rows = await meetChatMessagesTable(db)
    .where("channelId")
    .equals(uiChannelId)
    .filter((row) => row.unconfirmed !== undefined)
    .toArray();
  return rows.map((row) => row.id);
}

export type UnconfirmedVerdict = {
  /** `Date.now()` taken before the pull's first request. */
  startedAt: number;
  /** Every `/changes` page was drained (or a full list was read). False: no drop. */
  complete: boolean;
  /** Ids the pull listed as created or updated, plus the cursor-based list. */
  listed: ReadonlySet<string>;
  /** Ids the pull listed as destroyed. */
  destroyed: ReadonlySet<string>;
};

/**
 * Apply one finished pull's answer to this channel's unconfirmed rows.
 * Listed: confirmed. Destroyed: dropped. Not listed: dropped only when the
 * pull was complete and started after the preview. Returns the dropped count.
 */
export async function settleUnconfirmedChatMessages(
  username: string,
  uiChannelId: string,
  verdict: UnconfirmedVerdict,
): Promise<number> {
  const db = offlineDbForAccount(offlineAccountKeyFromUsername(username), "meet-chat");
  const table = meetChatMessagesTable(db);
  return db.transaction("rw", table, async () => {
    const rows = await table
      .where("channelId")
      .equals(uiChannelId)
      .filter((row) => row.unconfirmed !== undefined)
      .toArray();
    let dropped = 0;
    for (const row of rows) {
      if (verdict.listed.has(row.id)) {
        await table.put({ ...row, unconfirmed: undefined });
      } else if (verdict.destroyed.has(row.id)) {
        await table.delete(row.id);
        dropped++;
      } else if (verdict.complete && verdict.startedAt > (row.unconfirmed as number)) {
        await table.delete(row.id);
        dropped++;
      }
    }
    return dropped;
  });
}
