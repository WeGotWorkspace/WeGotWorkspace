import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnectivity } from "@/hooks/use-connectivity";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { useHybridBootstrap } from "@/lib/live/use-hybrid-bootstrap";
import {
  getMeetChatSyncRunner,
  meetChatBootstrapFromCached,
} from "@/lib/offline/meet-chat/meet-chat-hybrid-operations";
import { syncMeetChatInboundFromRest } from "@/lib/offline/meet-chat/meet-chat-inbound-sync";
import {
  notifyMeetChatCacheChanged,
  subscribeMeetChatCacheChanged,
} from "@/lib/offline/meet-chat/meet-chat-cache-changed";
import { readMeetChatBootstrapFromCache } from "@/lib/offline/meet-chat/meet-chat-offline-store";
import { useOfflineReconnectFlush } from "@/hooks/use-offline-reconnect-flush";
import {
  readOfflineMeetChatUsername,
  resolveMeetChatOfflineUsername,
} from "@/lib/offline/core/offline-session";
import type { MeetAppBootstrap, MeetUIData } from "@/lib/models/meet-types";
import {
  createDefaultMeetChatApiSource,
  type MeetChatApiSource,
} from "@/meet-core/src/meet-chat-api-source";
import { useMeetChatHistoryCatchUp } from "@/meet-core/src/use-meet-chat-history-catch-up";
import { useMeetChatInitialInbound } from "@/meet-core/src/use-meet-chat-initial-inbound";
import { useMeetChatLiveInbound } from "@/meet-core/src/use-meet-chat-live-inbound";
import {
  useMeetChatExternalInbound,
  useMeetChatExternalRefresh,
  withOwnWritesInMemory,
} from "@/meet-core/src/use-meet-chat-external-inbound";
import { isExternalAccount } from "@/lib/api/wgw/external-account";

type CachedList = NonNullable<Awaited<ReturnType<typeof readMeetChatBootstrapFromCache>>>;

function withCachedList(
  prev: MeetAppBootstrap | null,
  cached: CachedList,
): MeetAppBootstrap | null {
  if (!prev) return prev;
  return {
    ...prev,
    data: {
      ...prev.data,
      channels: cached.channels,
      messages: cached.messages,
      dmUnread: cached.dmUnread,
      ...(cached.directory !== undefined ? { directory: cached.directory } : {}),
      ...(cached.groups !== undefined ? { groups: cached.groups } : {}),
    },
  };
}

export function useMeetChatAPI(source?: MeetChatApiSource) {
  const { online } = useConnectivity();
  const resolvedSource = useMemo(() => source ?? createDefaultMeetChatApiSource(), [source]);
  const placeholderData = useMemo<MeetUIData>(
    () => ({
      defaultDisplayName: "Guest",
      rtc: {
        stunUrls: "",
        turnAvailable: false,
        forceRelay: false,
      },
      channels: [],
      messages: [],
    }),
    [],
  );

  const runBootstrap = useCallback(() => resolvedSource.loadBootstrap(), [resolvedSource]);
  const readCache = useCallback(async () => {
    if (!wgwLiveApiEnabled()) return null;
    const username = readOfflineMeetChatUsername();
    if (!username) return null;
    const cached = await readMeetChatBootstrapFromCache(username);
    return cached ? meetChatBootstrapFromCached(cached) : null;
  }, []);

  const { phase, error, data, load, successVersion, patchBootstrap } =
    useHybridBootstrap<MeetAppBootstrap>({
      load: runBootstrap,
      readCache,
    });

  // An outside account (a guest, a Project collaborator) keeps no chat copy on the device.
  const offlineUsername = useMemo(
    () =>
      wgwLiveApiEnabled() && !isExternalAccount()
        ? resolveMeetChatOfflineUsername(data?.session.user.username)
        : null,
    [data?.session.user.username],
  );

  const [listRefreshing, setListRefreshing] = useState(false);

  // The channel on screen: history pulls take it first (#2827).
  const openedChannelRef = useRef<string | null>(null);
  const openedChannel = useCallback(() => openedChannelRef.current, []);

  const patchFromCache = useCallback(async () => {
    if (!offlineUsername) return;
    const cached = await readMeetChatBootstrapFromCache(offlineUsername);
    if (!cached) return;
    // Patch list state only — session/rtc stay from the live bootstrap and
    // successVersion is untouched, so the workspace never remounts.
    patchBootstrap((prev) => withCachedList(prev, cached));
  }, [offlineUsername, patchBootstrap]);

  const bootstrapRef = useRef(data);
  bootstrapRef.current = data;
  const rawOperations = useMemo(
    () => resolvedSource.createOperations(bootstrapRef.current ?? undefined),
    // Hybrid ops close over username/displayName only. Recreating on every inbound
    // patch would drop in-memory read-marker dedupe.
    [resolvedSource, data?.session.user.displayName, data?.session.user.username],
  );

  const operations = useMemo(() => {
    if (!rawOperations?.markChannelRead) {
      return wgwLiveApiEnabled() && isExternalAccount()
        ? withOwnWritesInMemory(rawOperations, patchBootstrap)
        : rawOperations;
    }
    const markChannelRead = rawOperations.markChannelRead;
    return {
      ...rawOperations,
      markChannelRead: async (channelId: string) => {
        await markChannelRead(channelId);
        await patchFromCache();
      },
    };
  }, [patchBootstrap, patchFromCache, rawOperations]);

  const refreshExternal = useMeetChatExternalRefresh({
    resolvedSource,
    bootstrapRef,
    patchBootstrap,
  });
  // An external account keeps no device copy: the list is re-read from the server into memory.
  const applyInboundRefresh = useCallback(async () => {
    if (wgwLiveApiEnabled() && isExternalAccount()) return refreshExternal();
    if (!offlineUsername) return;
    try {
      // Show the channels as soon as they are known; history follows per channel.
      const { changed } = await syncMeetChatInboundFromRest(offlineUsername, {
        onChannels: patchFromCache,
        opened: openedChannel,
        onChannel: async (_channelId, channelChanged) => {
          if (channelChanged) await patchFromCache();
        },
      });
      if (changed) notifyMeetChatCacheChanged(offlineUsername);
    } finally {
      // A failed pull still applied the channels before it: show them.
      await patchFromCache();
    }
  }, [offlineUsername, openedChannel, patchFromCache, refreshExternal]);

  // Another tab wrote, flushed or pulled into the shared chat cache.
  useEffect(() => {
    if (!offlineUsername) return;
    return subscribeMeetChatCacheChanged(offlineUsername, () => {
      void patchFromCache().catch(() => undefined);
    });
  }, [offlineUsername, patchFromCache]);

  const refreshList = useCallback(() => {
    if (listRefreshing) return;
    setListRefreshing(true);
    void applyInboundRefresh()
      .catch(() => undefined)
      .finally(() => {
        setListRefreshing(false);
      });
  }, [applyInboundRefresh, listRefreshing]);

  const { start: startHistoryCatchUp, nudge: nudgeHistoryCatchUp } = useMeetChatHistoryCatchUp(
    offlineUsername,
    patchFromCache,
    openedChannel,
  );
  const channelOpened = useCallback(
    (channelId: string) => {
      openedChannelRef.current = channelId;
      nudgeHistoryCatchUp();
    },
    [nudgeHistoryCatchUp],
  );

  const reconnectSyncing = useOfflineReconnectFlush({
    enabled: Boolean(offlineUsername),
    flush: async () => {
      if (!offlineUsername) return;
      await getMeetChatSyncRunner(offlineUsername).flush();
      // Show what the flush did (sent, or refused: "Not sent") now. The pull
      // below is paced per channel and can take many seconds, and the flush
      // only tells the other tabs.
      await patchFromCache().catch(() => undefined);
      // A failed pull keeps what it applied; channels still without history retry.
      await applyInboundRefresh().catch(() => undefined);
      startHistoryCatchUp();
    },
  });

  useMeetChatInitialInbound({
    username: offlineUsername,
    online,
    ready: phase === "ready",
    applyInboundRefresh,
    startHistoryCatchUp,
  });

  useMeetChatLiveInbound({
    username: offlineUsername,
    enabled: online && phase === "ready",
    patchFromCache,
    onPush: nudgeHistoryCatchUp,
  });

  useMeetChatExternalInbound({
    enabled: online && phase === "ready" && wgwLiveApiEnabled() && isExternalAccount(),
    patchBootstrap,
    onReady: applyInboundRefresh,
  });

  return {
    phase,
    error,
    retry: load,
    successVersion,
    syncing: reconnectSyncing,
    listLoading: phase === "loading",
    listRefreshing,
    refreshList,
    session: data?.session ?? mockWorkspaceSession,
    data: data?.data ?? placeholderData,
    operations,
    patchFromCache,
    /** The person opened a channel: its history first, then any other this device still lacks. */
    channelOpened,
  };
}
