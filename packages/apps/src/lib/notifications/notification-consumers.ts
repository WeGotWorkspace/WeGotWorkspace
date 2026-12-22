import type { NotificationInboxItem } from "@/lib/models/notifications-types";

/** Sends inbox row ids with another request; true when the server marked them read. */
export type NotificationCarrier = (ids: string[]) => Promise<boolean>;

/**
 * A surface the user is looking at, such as an open Meet channel or Docs file
 * (#2986). Unread rows it matches are read the moment they arrive: they never
 * reach the tray or the local-ack. With `carry` they go with that surface's
 * own request (the Meet read-marker post) instead of `POST /notifications/ack`.
 */
export type NotificationConsumer = {
  /** False while the surface is hidden or not caught up. */
  match: (item: NotificationInboxItem) => boolean;
  carry?: NotificationCarrier;
};

export type ConsumedRows = {
  /** Rows no consumer took. */
  kept: NotificationInboxItem[];
  /** Taken rows per consumer, each row once (the first consumer that matches). */
  taken: Map<NotificationConsumer, string[]>;
};

export function consumeRows(
  list: readonly NotificationInboxItem[],
  consumers: Iterable<NotificationConsumer>,
): ConsumedRows {
  const active = [...consumers];
  const kept: NotificationInboxItem[] = [];
  const taken = new Map<NotificationConsumer, string[]>();
  for (const item of list) {
    const consumer = active.find((candidate) => candidate.match(item));
    if (!consumer) {
      kept.push(item);
      continue;
    }
    const ids = taken.get(consumer) ?? [];
    ids.push(item.id);
    taken.set(consumer, ids);
  }
  return { kept, taken };
}
