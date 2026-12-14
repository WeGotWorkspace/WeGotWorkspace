import { useEffect, useRef, useState } from "react";
import { chatMessageFromWire, meetChannelFromWire } from "@/lib/api/wgw/meet-chat";
import type { WgwChatChannel, WgwChatMessage } from "@/lib/api/wgw/meet-chat";
import { createMeetChatJmapClient } from "@/lib/api/wgw/meet-chat-jmap";
import { LIVE_ADAPTER_SOURCES } from "@/lib/live/sources";
import { useLivePull } from "@/lib/live/use-live-pull";
import { usePushBackupPoll } from "@/lib/live/use-push-backup-poll";
import { JmapChatAdapter, type JmapChatChannel, type JmapChatMessage } from "@/lib/jmap-client";
import type { MeetAppBootstrap } from "@/lib/models/meet-types";
import { upsertMeetChatMessage } from "@/meet-core/src/meet-chat-thread";

type PatchBootstrap = (update: (prev: MeetAppBootstrap | null) => MeetAppBootstrap | null) => void;

const toMessage = (message: JmapChatMessage) => chatMessageFromWire(message as WgwChatMessage);
const toChannel = (channel: JmapChatChannel) =>
  meetChannelFromWire(channel as unknown as WgwChatChannel);

function withData(
  prev: MeetAppBootstrap | null,
  change: (data: MeetAppBootstrap["data"]) => Partial<MeetAppBootstrap["data"]>,
): MeetAppBootstrap | null {
  if (!prev) return prev;
  return { ...prev, data: { ...prev.data, ...change(prev.data) } };
}

/** A message the server pushed: added, or replaced by id. Memory only. */
export function mergeRemoteMessage(
  prev: MeetAppBootstrap | null,
  message: JmapChatMessage,
): MeetAppBootstrap | null {
  return withData(prev, (data) => ({
    messages: upsertMeetChatMessage(data.messages ?? [], toMessage(message)),
  }));
}

export function removeRemoteMessage(
  prev: MeetAppBootstrap | null,
  messageId: string,
): MeetAppBootstrap | null {
  return withData(prev, (data) => ({
    messages: (data.messages ?? []).filter((row) => row.id !== messageId),
  }));
}

export function mergeRemoteChannel(
  prev: MeetAppBootstrap | null,
  channel: JmapChatChannel,
): MeetAppBootstrap | null {
  return withData(prev, (data) => {
    const next = toChannel(channel);
    const channels = data.channels ?? [];
    return {
      channels: channels.some((row) => row.id === next.id)
        ? channels.map((row) => (row.id === next.id ? next : row))
        : [...channels, next],
    };
  });
}

export function removeRemoteChannel(
  prev: MeetAppBootstrap | null,
  channelId: string,
): MeetAppBootstrap | null {
  return withData(prev, (data) => ({
    channels: (data.channels ?? []).filter((row) => row.id !== channelId),
    messages: (data.messages ?? []).filter((row) => row.channelId !== channelId),
  }));
}

export function replaceRemoteSnapshot(
  prev: MeetAppBootstrap | null,
  snapshot: { channels: JmapChatChannel[]; messages: JmapChatMessage[] },
): MeetAppBootstrap | null {
  return withData(prev, () => ({
    channels: snapshot.channels.map(toChannel),
    messages: snapshot.messages.map(toMessage),
  }));
}

/**
 * Live inbound chat for an external account (#2841 chunk E). It keeps no device copy, so the
 * JMAP chat adapter merges what the server pushes into the in-memory bootstrap and writes
 * nothing to IndexedDB: a member's reply shows in the guest's open channel without a reload.
 */
export function useMeetChatExternalInbound({
  enabled,
  patchBootstrap,
}: {
  enabled: boolean;
  patchBootstrap: PatchBootstrap;
}): void {
  const [adapter, setAdapter] = useState<JmapChatAdapter | null>(null);
  const latestPatch = useRef(patchBootstrap);
  useEffect(() => {
    latestPatch.current = patchBootstrap;
  }, [patchBootstrap]);

  useEffect(() => {
    if (!enabled) return;
    const patch: PatchBootstrap = (update) => latestPatch.current(update);
    const next = new JmapChatAdapter({
      client: createMeetChatJmapClient(),
      onRemoteMessage: (message) => patch((prev) => mergeRemoteMessage(prev, message)),
      onRemoteMessageDestroyed: (id) => patch((prev) => removeRemoteMessage(prev, id)),
      onRemoteChannel: (channel) => patch((prev) => mergeRemoteChannel(prev, channel)),
      onRemoteChannelDestroyed: (id) => patch((prev) => removeRemoteChannel(prev, id)),
      onRefetchAll: (snapshot) => patch((prev) => replaceRemoteSnapshot(prev, snapshot)),
      onSyncError: (error: unknown) => console.warn("[meet-chat] live inbound sync failed", error),
    });
    let cancelled = false;
    void next
      .initialize()
      .then(() => {
        if (!cancelled) setAdapter(next);
      })
      .catch(() => {
        // No chat capability: refresh and reload still read from the server.
      });
    return () => {
      cancelled = true;
      next.stopPolling();
      setAdapter(null);
    };
  }, [enabled]);

  usePushBackupPoll(adapter, LIVE_ADAPTER_SOURCES.MeetChat.backup.intervalMs);
  useLivePull("MeetChat", ({ states, accountId }) => adapter?.syncIfStale(states, accountId), {
    enabled: adapter !== null,
    scope: adapter,
  });
}
