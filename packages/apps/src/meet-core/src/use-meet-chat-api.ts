import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConnectivity } from "@/hooks/use-connectivity";
import { mockWorkspaceSession } from "@/lib/api/mock/workspace-session-mock";
import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { useHybridBootstrap } from "@/lib/live/use-hybrid-bootstrap";
import {
  getMeetChatSyncRunner,
  refreshMeetChatDirectoryCache,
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
import { useMeetChatLiveInbound } from "@/meet-core/src/use-meet-chat-live-inbound";
import {
  useMeetChatExternalInbound,
  useMeetChatExternalRefresh,
  withOwnWritesInMemory,
} from "@/meet-core/src/use-meet-chat-external-inbound";
import { useLivePull } from "@/lib/live/use-live-pull";
import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";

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

  const offlineUsername = useMemo(
    () =>
      wgwLiveApiEnabled() ? resolveMeetChatOfflineUsername(data?.session.user.username) : null,
    [data?.session.user.username],
  );

  const [listRefreshing, setListRefreshing] = useState(false);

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
      return wgwLiveApiEnabled() && keepsNoOfflineCopy()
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
    if (wgwLiveApiEnabled() && keepsNoOfflineCopy()) return refreshExternal();
    if (!offlineUsername) return;
    try {
      // Show the channels as soon as they are known; history follows per channel.
      const { changed } = await syncMeetChatInboundFromRest(offlineUsername, {
        onChannels: patchFromCache,
      });
      if (changed) notifyMeetChatCacheChanged(offlineUsername);
    } finally {
      // A failed pull still applied the channels before it: show them.
      await patchFromCache();
    }
  }, [offlineUsername, patchFromCache, refreshExternal]);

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

  const applyInboundRefreshRef = useRef(applyInboundRefresh);
  applyInboundRefreshRef.current = applyInboundRefresh;
  const startHistoryCatchUpRef = useRef(startHistoryCatchUp);
  startHistoryCatchUpRef.current = startHistoryCatchUp;
  const didInitialInboundRef = useRef(false);
  useEffect(() => {
    didInitialInboundRef.current = false;
  }, [offlineUsername]);

  // Inbound catch-up after first paint: cache (channels + directory) already
  // mounted the workspace. Flush + REST history must not block the DM rail.
  useEffect(() => {
    if (!offlineUsername || !online || phase !== "ready") return;
    if (typeof window === "undefined") return;
    if (!wgwLiveApiEnabled()) return;
    if (didInitialInboundRef.current) return;
    didInitialInboundRef.current = true;
    let cancelled = false;
    const username = offlineUsername;
    void getMeetChatSyncRunner(username)
      .flush()
      .then(() => {
        if (cancelled) return;
        return applyInboundRefreshRef.current();
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) startHistoryCatchUpRef.current();
      });
    return () => {
      cancelled = true;
    };
  }, [offlineUsername, online, phase]);

  useMeetChatLiveInbound({
    username: offlineUsername,
    enabled: online && phase === "ready",
    patchFromCache,
    onPush: nudgeHistoryCatchUp,
    onChannelDestroyed: async () => {
      // The Project DM rail is the directory: re-read it so a removed person leaves it.
      if (!offlineUsername || !wgwLiveApiEnabled() || keepsNoOfflineCopy()) return;
      await refreshMeetChatDirectoryCache(offlineUsername);
      await patchFromCache();
    },
  });

  // Removing a collaborator bumps the Team marker and deletes no member DM collection, so a member
  // gets no destroyed channel: the Projects push is what tells the rail to re-read the directory.
  useLivePull(
    "Projects",
    async () => {
      if (!offlineUsername) return;
      await refreshMeetChatDirectoryCache(offlineUsername);
      await patchFromCache();
    },
    {
      enabled:
        Boolean(offlineUsername) &&
        online &&
        phase === "ready" &&
        wgwLiveApiEnabled() &&
        !keepsNoOfflineCopy(),
    },
  );

  useMeetChatExternalInbound({
    enabled: online && phase === "ready" && wgwLiveApiEnabled() && keepsNoOfflineCopy(),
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
    /** The person opened a channel: pull any history this device still lacks now. */
    nudgeHistoryCatchUp,
  };
}
