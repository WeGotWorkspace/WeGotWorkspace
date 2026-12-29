import { useMeetChatDirectoryRefresh } from "@/meet-core/src/use-meet-chat-directory-refresh";
import { useEffect, useRef, useState } from "react";
import { meetChatJmap } from "@/lib/api/wgw/meet-chat-jmap";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { LIVE_ADAPTER_SOURCES } from "@/lib/live/sources";
import { useLiveSource } from "@/lib/live/use-live-source";
import { JmapChatAdapter } from "@/lib/jmap-client";
import { syncMeetChatLiveRound } from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import { readMeetChatCursor } from "@/lib/offline/meet-chat/meet-chat-jmap-pull";
import { notifyMeetChatCacheChanged } from "@/lib/offline/meet-chat/meet-chat-cache-changed";

/** Backup `/changes` poll while push is not healthy: chat cadence (Notes polls every 10 s). */
export const CHAT_CHANGES_POLL_MS = LIVE_ADAPTER_SOURCES.MeetChat.backup.intervalMs;

const noSharedRepaint = () => undefined;

type UseMeetChatLiveInboundArgs = {
  /** Account of the offline cache; null until the bootstrap knows it. */
  username: string | null;
  /** Online and bootstrapped: the inbound sync may run. */
  enabled: boolean;
  /** Re-read the cache into the list after an ingest. */
  patchFromCache: () => Promise<void>;
  /** Every chat push (the doorbell rang), after its `/changes` round. */
  onPush?: () => void;
};

/**
 * Live inbound Meet chat sync over JMAP (#1667): a push for `ChatMessage` or
 * `ChatChannel` runs one round when the pushed state differs from the stored
 * cursor. The round is the same pull as opening Meet (`syncMeetChatLiveRound`,
 * #3218): one request for every channel, from the cursor in the chat cache, on
 * the page's one chat client, so the cursor the push compares is the one the
 * last pull stored. The poll backs it up every 4 s, only while push is not
 * healthy. One tab per browser does this; the others re-read the cache it
 * writes (#2252). Peers on the mesh still see a message first through the mesh
 * preview (`meet-mesh-sot.ts`); this is the server-authoritative path, and the
 * only one for peers without a mesh.
 */
export function useMeetChatLiveInbound({
  username,
  enabled,
  patchFromCache,
  onPush,
}: UseMeetChatLiveInboundArgs): void {
  const [adapter, setAdapter] = useState<JmapChatAdapter | null>(null);
  const latestPatch = useRef(patchFromCache);
  // A destroyed channel (a Project DM closes this way) changes who may be messaged.
  const onDestroyed = useMeetChatDirectoryRefresh({ username, enabled, patchFromCache });
  const latestDestroyed = useRef(onDestroyed);
  latestDestroyed.current = onDestroyed;
  useEffect(() => {
    latestPatch.current = patchFromCache;
  }, [patchFromCache]);

  useEffect(() => {
    if (!username || !enabled) return;
    if (typeof window === "undefined" || !wgwLiveApiEnabled()) return;

    let cancelled = false;
    let started: JmapChatAdapter | null = null;
    void meetChatJmap()
      .then(async ({ client, accountId }) => {
        if (cancelled) return;
        const next = new JmapChatAdapter({
          client,
          accountId,
          readCursor: () => readMeetChatCursor(username),
          pull: async ({ reset }) => {
            const result = await syncMeetChatLiveRound(username, { reset });
            if (!result.changed) return;
            // This tab repaints; the others re-read the shared cache when told.
            notifyMeetChatCacheChanged(username);
            await latestPatch.current().catch(() => undefined);
            if (result.destroyedChannels.length > 0) {
              await latestDestroyed.current().catch(() => undefined);
            }
          },
          onSyncError: (error: unknown) =>
            console.warn("[meet-chat] live inbound sync failed", error),
        });
        await next.initialize();
        if (cancelled) return;
        started = next;
        setAdapter(next);
      })
      .catch(() => {
        // Session without the chat capability: the reconnect and refresh paths still converge.
      });

    return () => {
      cancelled = true;
      started?.stopPolling();
      setAdapter(null);
    };
  }, [enabled, username]);

  // The syncing tab already tells the others per write (`notifyMeetChatCacheChanged`).
  const latestOnPush = useRef(onPush);
  useEffect(() => {
    latestOnPush.current = onPush;
  }, [onPush]);

  // The doorbell also retries history this device still lacks (a failed first pull).
  useLiveSource("MeetChat", adapter, {
    username,
    onSharedRound: noSharedRepaint,
    afterRing: () => latestOnPush.current?.(),
  });
}
