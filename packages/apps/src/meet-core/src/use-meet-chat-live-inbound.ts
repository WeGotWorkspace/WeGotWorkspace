import { useMeetChatDirectoryRefresh } from "@/meet-core/src/use-meet-chat-directory-refresh";
import { useEffect, useRef, useState } from "react";
import {
  chatMessageFromWire,
  type WgwChatChannel,
  type WgwChatMessage,
} from "@/lib/api/wgw/meet-chat";
import { createMeetChatJmapClient } from "@/lib/api/wgw/meet-chat-jmap";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { LIVE_ADAPTER_SOURCES } from "@/lib/live/sources";
import { useLiveSource } from "@/lib/live/use-live-source";
import { JmapChatAdapter, type JmapChatChannel, type JmapChatMessage } from "@/lib/jmap-client";
import { backfillChatChannelHistory } from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import {
  ingestRemoteChatChannel,
  ingestRemoteChatChannelDestroyed,
  ingestRemoteChatMessage,
  ingestRemoteChatMessageDestroyed,
  reconcileMeetChatSnapshot,
} from "@/lib/offline/meet-chat/meet-chat-jmap-inbound";
import { notifyMeetChatCacheChanged } from "@/lib/offline/meet-chat/meet-chat-cache-changed";
import { isChatChannelBackfilled } from "@/lib/offline/meet-chat/meet-chat-offline-store";

/** Backup `/changes` poll while push is not healthy: chat cadence (Notes polls every 10 s). */
export const CHAT_CHANGES_POLL_MS = LIVE_ADAPTER_SOURCES.MeetChat.backup.intervalMs;

const noSharedRepaint = () => undefined;

/** JMAP wire chat objects mirror the REST schemas: see docs/meet-chat-client.md. */
function jmapChatMessageToApp(message: JmapChatMessage) {
  return chatMessageFromWire(message as WgwChatMessage);
}

function jmapChatChannelToWire(channel: JmapChatChannel): WgwChatChannel {
  return channel as unknown as WgwChatChannel;
}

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
 * `ChatChannel` runs one `/changes` round when the pushed state differs from
 * the adapter's own. The poll backs it up every 4 s, only while push
 * is not healthy. One tab per browser does this; the others re-read the cache
 * it writes (#2252). Peers on the mesh still see a message first through the mesh
 * preview (`meet-mesh-sot.ts`); this is the server-authoritative path, and the
 * only one for peers without a mesh. Without the chat capability the REST
 * reconnect and refresh paths still converge.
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

    // This tab repaints; the others re-read the shared cache when told.
    const ingested = (work: Promise<unknown>) => {
      next.ingesting(work);
      // A failed write is the adapter's to handle: it rewinds the cursor.
      void work
        .then(() => {
          notifyMeetChatCacheChanged(username);
          return latestPatch.current();
        })
        .catch(() => undefined);
    };
    const next: JmapChatAdapter = new JmapChatAdapter({
      client: createMeetChatJmapClient(),
      onRemoteMessage: (message) =>
        ingested(ingestRemoteChatMessage(username, jmapChatMessageToApp(message))),
      onRemoteMessageDestroyed: (messageId) =>
        ingested(ingestRemoteChatMessageDestroyed(username, messageId)),
      onRemoteChannel: (channel) =>
        ingested(
          (async () => {
            await ingestRemoteChatChannel(username, jmapChatChannelToWire(channel));
            // A channel newly shared or created remotely needs its history pulled once.
            if (!(await isChatChannelBackfilled(username, channel.id))) {
              await backfillChatChannelHistory(username, channel.id);
            }
          })(),
        ),
      onRemoteChannelDestroyed: (channelId) =>
        ingested(
          ingestRemoteChatChannelDestroyed(username, channelId).then(() =>
            latestDestroyed.current().catch(() => undefined),
          ),
        ),
      onRefetchAll: ({ channels, messages }) =>
        ingested(
          reconcileMeetChatSnapshot(
            username,
            channels.map(jmapChatChannelToWire),
            messages.map(jmapChatMessageToApp),
          ),
        ),
      onSyncError: (error: unknown) => console.warn("[meet-chat] live inbound sync failed", error),
    });

    let cancelled = false;
    void next
      .initialize()
      .then(() => {
        if (!cancelled) setAdapter(next);
      })
      .catch(() => {
        // Session without the chat capability: the REST reconnect and refresh
        // paths still converge state.
      });

    return () => {
      cancelled = true;
      next.stopPolling();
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
