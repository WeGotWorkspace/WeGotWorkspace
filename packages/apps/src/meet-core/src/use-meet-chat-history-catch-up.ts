import { useCallback, useEffect, useRef } from "react";
import { retryUntilDone, type RetryUntilDone } from "@/lib/offline/core/retry-until-done";
import { notifyMeetChatCacheChanged } from "@/lib/offline/meet-chat/meet-chat-cache-changed";
import {
  catchUpMissingChatHistory,
  listChatChannelsMissingHistory,
} from "@/lib/offline/meet-chat/meet-chat-inbound-sync";

const noOpened = (): null => null;

/**
 * Pulls the history of channels this device has none of yet: a first pull
 * that failed (a 503, a dropped connection) is tried again with a backoff, and
 * at once when a chat push rings (`nudge`) or the person opens a channel. It
 * stops once every cached channel has its history: a retry, not a poll.
 * `start` begins a new round after the first inbound pull and after a reconnect.
 */
export function useMeetChatHistoryCatchUp(
  username: string | null,
  patchFromCache: () => Promise<void>,
  /** The channel on screen: its history goes first, in the foreground (#2827). */
  opened: () => string | null = noOpened,
): { start: () => void; nudge: () => void } {
  const current = useRef<{ retry: RetryUntilDone; abort: AbortController } | null>(null);

  const stop = useCallback(() => {
    current.current?.abort.abort();
    current.current?.retry.cancel();
    current.current = null;
  }, []);

  const start = useCallback(() => {
    if (!username) return;
    stop();
    const abort = new AbortController();
    const retry = retryUntilDone({
      run: async () => {
        try {
          // Each channel shows as soon as its history is in, not after the whole walk.
          const { changed } = await catchUpMissingChatHistory(username, {
            opened,
            onChannel: patchFromCache,
          });
          if (changed) notifyMeetChatCacheChanged(username);
        } finally {
          await patchFromCache();
        }
      },
      done: async () => (await listChatChannelsMissingHistory(username, opened())).length === 0,
      signal: abort.signal,
    });
    current.current = { retry, abort };
  }, [opened, patchFromCache, stop, username]);

  const nudge = useCallback(() => {
    current.current?.retry.nudge();
  }, []);

  useEffect(() => stop, [stop, username]);

  return { start, nudge };
}
