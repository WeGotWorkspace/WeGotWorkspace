import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { chatMessageFromWire, meetChannelFromWire } from "@/lib/api/wgw/meet-chat";
import type { WgwChatChannel, WgwChatMessage } from "@/lib/api/wgw/meet-chat";
import { createMeetChatJmapClient } from "@/lib/api/wgw/meet-chat-jmap";
import { LIVE_ADAPTER_SOURCES } from "@/lib/live/sources";
import { useLivePull } from "@/lib/live/use-live-pull";
import { usePushBackupPoll } from "@/lib/live/use-push-backup-poll";
import { JmapChatAdapter, type JmapChatChannel, type JmapChatMessage } from "@/lib/jmap-client";
import type { ChatMessage, MeetAppBootstrap, MeetChatOperations } from "@/lib/models/meet-types";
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

const messageSignature = (row: ChatMessage) =>
  JSON.stringify([
    row.body,
    row.editedAt ?? null,
    row.deletedAt ?? null,
    row.replyCount ?? 0,
    row.reactions,
    row.parentId ?? null,
  ]);

/**
 * A server re-read of the list that was in flight while pushes and the guest's own writes
 * landed. `baseline` is the list when the read started, `current` the list now. A row changed
 * since the baseline (added, edited, bumped, tombstoned, destroyed) keeps its current state.
 */
export function mergeFreshMessages(
  baseline: ChatMessage[],
  current: ChatMessage[],
  fresh: ChatMessage[],
): ChatMessage[] {
  const base = new Map(baseline.map((row) => [row.id, messageSignature(row)]));
  const now = new Map(current.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const merged: ChatMessage[] = [];
  for (const row of fresh) {
    seen.add(row.id);
    const mine = now.get(row.id);
    if (!mine) {
      if (base.has(row.id)) continue; // destroyed during the read
      merged.push(row);
      continue;
    }
    const was = base.get(row.id);
    merged.push(was !== undefined && messageSignature(mine) === was ? row : mine);
  }
  for (const row of current) {
    if (seen.has(row.id)) continue;
    if (base.get(row.id) !== messageSignature(row)) merged.push(row);
  }
  return merged;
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

/** The guest's own write, already converted: added or replaced by id. Memory only. */
export function applyOwnMessage(
  prev: MeetAppBootstrap | null,
  saved: ChatMessage,
): MeetAppBootstrap | null {
  return withData(prev, (data) => {
    const rows = data.messages ?? [];
    const before = rows.find((row) => row.id === saved.id);
    const next = {
      ...saved,
      replyCount: saved.replyCount ?? before?.replyCount,
    };
    const messages = upsertMeetChatMessage(rows, next);
    return {
      messages:
        before || !saved.parentId
          ? messages
          : messages.map((row) =>
              row.id === saved.parentId ? { ...row, replyCount: (row.replyCount ?? 0) + 1 } : row,
            ),
    };
  });
}

/** The guest deleted a message: keep a tombstone so a later merge does not restore the body. */
export function applyOwnDelete(
  prev: MeetAppBootstrap | null,
  messageId: string,
  now: number = Date.now(),
): MeetAppBootstrap | null {
  return withData(prev, (data) => ({
    messages: (data.messages ?? []).map((row) =>
      row.id === messageId ? { ...row, body: "", deletedAt: now } : row,
    ),
  }));
}

/**
 * Wraps an external account's chat writes so each successful one also lands in the in-memory
 * bootstrap. The server's push does not echo it, and the session list is replaced from the
 * bootstrap whenever a member's message merges in.
 */
export function withOwnWritesInMemory(
  operations: MeetChatOperations | undefined,
  patchBootstrap: PatchBootstrap,
): MeetChatOperations | undefined {
  if (!operations) return operations;
  const { sendMessage, editMessage, deleteMessage, react } = operations;
  const keep = (saved: ChatMessage) => {
    patchBootstrap((prev) => applyOwnMessage(prev, saved));
    return saved;
  };
  return {
    ...operations,
    ...(sendMessage
      ? {
          sendMessage: async (...args: Parameters<typeof sendMessage>) =>
            keep(await sendMessage(...args)),
        }
      : {}),
    ...(editMessage
      ? {
          editMessage: async (...args: Parameters<typeof editMessage>) =>
            keep(await editMessage(...args)),
        }
      : {}),
    ...(react
      ? { react: async (...args: Parameters<typeof react>) => keep(await react(...args)) }
      : {}),
    ...(deleteMessage
      ? {
          deleteMessage: async (...args: Parameters<typeof deleteMessage>) => {
            await deleteMessage(...args);
            patchBootstrap((prev) => applyOwnDelete(prev, args[0]));
          },
        }
      : {}),
  };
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
  onReady,
}: {
  enabled: boolean;
  patchBootstrap: PatchBootstrap;
  /** The adapter is primed: re-read the server list, as it missed what came before this point. */
  onReady?: () => Promise<void>;
}): void {
  const [adapter, setAdapter] = useState<JmapChatAdapter | null>(null);
  const latestPatch = useRef(patchBootstrap);
  const latestReady = useRef(onReady);
  useEffect(() => {
    latestPatch.current = patchBootstrap;
    latestReady.current = onReady;
  }, [patchBootstrap, onReady]);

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
        if (cancelled) return;
        setAdapter(next);
        void latestReady.current?.().catch(() => undefined);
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

/** Re-reads an external account's list from the server into memory, merging in-flight changes. */
export function useMeetChatExternalRefresh({
  resolvedSource,
  bootstrapRef,
  patchBootstrap,
}: {
  resolvedSource: { loadBootstrap: () => Promise<MeetAppBootstrap> };
  bootstrapRef: MutableRefObject<MeetAppBootstrap | null>;
  patchBootstrap: PatchBootstrap;
}): () => Promise<void> {
  const sequenceRef = useRef(0);
  return useCallback(async () => {
    const sequence = ++sequenceRef.current;
    const baseline = bootstrapRef.current?.data.messages ?? [];
    const fresh = await resolvedSource.loadBootstrap();
    if (sequence !== sequenceRef.current) return;
    patchBootstrap((prev) =>
      withData(prev, (data) => ({
        ...fresh.data,
        messages: mergeFreshMessages(baseline, data.messages ?? [], fresh.data.messages ?? []),
        rtc: data.rtc,
      })),
    );
  }, [bootstrapRef, patchBootstrap, resolvedSource]);
}
