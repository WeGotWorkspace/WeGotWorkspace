/**
 * How long a channel's read-marker post waits for more reasons to send (#2986).
 * One chat message wakes a reader twice at nearly the same time: the JMAP
 * round brings the message (the marker moves) and the inbox read brings its
 * notification row (the row should be cleared). Waiting this long lets both go
 * in one `ChatChannel/set` read-marker update (#3218). The local unread count is
 * zeroed at once; only the post waits.
 */
export const READ_MARKER_COALESCE_MS = 750;

/** `ChatReadMarkerPutRequest` accepts at most this many `notificationIds`. */
const MAX_IDS_PER_POST = 100;

/** What one post for a channel carries: the inbox rows it should clear. */
export type ReadMarkerSend = (channelId: string, notificationIds: string[]) => Promise<boolean>;

type Pending = {
  ids: Set<string>;
  timer: ReturnType<typeof setTimeout>;
  waiters: Array<(carried: boolean) => void>;
};

export type ReadMarkerCoalescer = {
  /**
   * Ask for a post for `channelId`, carrying `notificationIds` if any. Calls
   * within {@link READ_MARKER_COALESCE_MS} share one post. Resolves true when
   * the post carried these ids (the server marked them read), false otherwise.
   * Never rejects.
   */
  request: (channelId: string, notificationIds?: readonly string[]) => Promise<boolean>;
  /** Send every waiting post now, e.g. when the page is hidden or closed. */
  flushAll: () => void;
};

/**
 * Per channel, at most one read-marker post per window, and never two at
 * once: a request that arrives while a post is in flight waits for the next
 * window. `send` reads the marker target when it runs, so the post carries
 * the newest message.
 */
export function createReadMarkerCoalescer(
  send: ReadMarkerSend,
  delayMs: number = READ_MARKER_COALESCE_MS,
): ReadMarkerCoalescer {
  const pending = new Map<string, Pending>();
  /** Per channel, the last post scheduled; the next one starts after it. */
  const tails = new Map<string, Promise<void>>();

  const onPageHide = () => flushAll();
  const onVisibility = () => {
    if (document.visibilityState === "hidden") flushAll();
  };
  const listen = (on: boolean) => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (on) {
      window.addEventListener("pagehide", onPageHide);
      document.addEventListener("visibilitychange", onVisibility);
    } else {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibility);
    }
  };

  /** Sends one window's ids; true when every post carried them. */
  const post = async (channelId: string, ids: string[]): Promise<boolean> => {
    try {
      // The server refuses more than 100 ids in one post, and that 400 would drop the marker too.
      let carried = true;
      let from = 0;
      do {
        const sent = await send(channelId, ids.slice(from, from + MAX_IDS_PER_POST));
        carried = carried && sent;
        from += MAX_IDS_PER_POST;
      } while (from < ids.length);
      return carried;
    } catch {
      return false;
    }
  };

  const run = (channelId: string): Promise<void> => {
    const entry = pending.get(channelId);
    if (!entry) return Promise.resolve();
    clearTimeout(entry.timer);
    pending.delete(channelId);
    if (pending.size === 0) listen(false);
    // Chain on the channel's tail, so its posts go strictly one after another.
    const previous = tails.get(channelId) ?? Promise.resolve();
    const tail = previous.then(async () => {
      const carried = await post(channelId, [...entry.ids]);
      for (const resolve of entry.waiters) resolve(carried);
    });
    tails.set(channelId, tail);
    void tail.then(() => {
      if (tails.get(channelId) === tail) tails.delete(channelId);
    });
    return tail;
  };

  const flushAll = () => {
    for (const channelId of [...pending.keys()]) void run(channelId);
  };

  const request = (channelId: string, notificationIds: readonly string[] = []) =>
    new Promise<boolean>((resolve) => {
      let entry = pending.get(channelId);
      if (!entry) {
        if (pending.size === 0) listen(true);
        entry = {
          ids: new Set(),
          timer: setTimeout(() => void run(channelId), delayMs),
          waiters: [],
        };
        pending.set(channelId, entry);
      }
      for (const id of notificationIds) entry.ids.add(id);
      entry.waiters.push(resolve);
    });

  return { request, flushAll };
}
