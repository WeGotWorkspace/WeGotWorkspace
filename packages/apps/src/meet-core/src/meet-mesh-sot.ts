/**
 * Meet mesh acceleration — single source of truth.
 *
 * Server REST + JMAP / room-status poll stay authoritative. This module owns
 * every hint we put on the principal presence mesh: apply (Dexie ingest) and
 * wrap (fan out after a successful local write). Payloads are untrusted —
 * `authorId` / reactor must match the signaling sender; the sender must be a
 * reader on the channel's `members` roster. Unknown channels are
 * dropped. Every successful write also sends the channel's members a
 * content-free `check-now`, so their push hub asks the server at once (#1662).
 */
import { readChatProtectedMessageIds } from "@/lib/offline/meet-chat/meet-chat-jmap-inbound";
import {
  getCachedChatMessage,
  rewriteCachedChatMessage,
  upsertChatMessageInCache,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import { armUnconfirmedFallback } from "@/lib/offline/meet-chat/meet-chat-unconfirmed-fallback";
import {
  acceptMeetMeshSender,
  applyMeetMeshChatMessage,
  type MeetMeshChannelAcl,
} from "@/meet-core/src/meet-mesh-inbound";
import {
  meetMeshChatMessageFromApp,
  meetMeshReceiveChannelId,
} from "@/meet-core/src/meet-mesh-message";
import type { ChatMessage, MeetChannel, MeetChatOperations } from "@/lib/models/meet-types";
import { presenceCallActiveEnvelope } from "@/presence-core/src/presence-envelope";
import type { PresenceEnvelope, PresenceMeetFanoutEvent } from "@/presence-core/src/presence-types";

export type MeetMeshApplyResult = "applied" | "dropped";

function receiveChannelId(channelId: string, senderUsername: string): string {
  return meetMeshReceiveChannelId(channelId, senderUsername);
}

function applyReaction(
  message: ChatMessage,
  emoji: string,
  authorId: string,
  on: boolean,
): ChatMessage {
  const reactions = message.reactions.map((row) => ({ ...row, authors: [...row.authors] }));
  const existing = reactions.find((row) => row.emoji === emoji);
  if (on) {
    if (!existing) reactions.push({ emoji, authors: [authorId] });
    else if (!existing.authors.includes(authorId)) existing.authors.push(authorId);
  } else if (existing) {
    existing.authors = existing.authors.filter((id) => id !== authorId);
  }
  return { ...message, reactions: reactions.filter((row) => row.authors.length > 0) };
}

async function bumpParentReplyCount(username: string, parentId: string | null | undefined) {
  if (!parentId) return;
  const parent = await getCachedChatMessage(username, parentId);
  if (!parent) return;
  await upsertChatMessageInCache(username, {
    ...parent,
    replyCount: (parent.replyCount ?? 0) + 1,
  });
}

async function applyMessage(
  username: string,
  senderUsername: string,
  message: PresenceMeetFanoutEvent & { kind: "channel-message" },
  knownChannelIds: ReadonlySet<string>,
  acl?: MeetMeshChannelAcl,
  onFallbackPulled?: () => void,
): Promise<MeetMeshApplyResult> {
  // Applied only when the preview created a NEW unconfirmed row; an id that
  // already has a row is left alone (no overwrite, no flag, no reply bump).
  const result = await applyMeetMeshChatMessage({
    username,
    senderUsername,
    message: message.message,
    knownChannelIds,
    acl,
  });
  if (result !== "applied") return result;
  await bumpParentReplyCount(username, message.message.parentId);
  armUnconfirmedFallback(
    username,
    receiveChannelId(message.message.channelId, senderUsername),
    onFallbackPulled,
  );
  return result;
}

/**
 * Edit a cached message from a peer hint. The row must exist, belong to the
 * event's channel and (for edit and delete) be the sender's own; the check
 * runs on the row as stored inside the write, not on an earlier read. A
 * hint keeps the row's `unconfirmed` mark: it confirms nothing.
 */
async function rewriteFromPeer(
  username: string,
  messageId: string,
  channelId: string,
  edit: (current: ChatMessage) => ChatMessage | null,
): Promise<MeetMeshApplyResult> {
  if ((await readChatProtectedMessageIds(username)).has(messageId)) return "dropped";
  const written = await rewriteCachedChatMessage(username, messageId, (current) =>
    current.channelId === channelId ? edit(current) : null,
  );
  return written ? "applied" : "dropped";
}

async function applyPatch(
  username: string,
  event: PresenceMeetFanoutEvent & { kind: "channel-message-patch" },
  knownChannelIds: ReadonlySet<string>,
  acl?: MeetMeshChannelAcl,
): Promise<MeetMeshApplyResult> {
  const channelId = receiveChannelId(event.channel, event.senderUsername);
  if (!acceptMeetMeshSender(channelId, event.senderUsername, knownChannelIds, acl)) {
    return "dropped";
  }
  return rewriteFromPeer(username, event.id, channelId, (current) =>
    current.authorId === event.senderUsername
      ? { ...current, body: event.body, editedAt: event.editedAt }
      : null,
  );
}

async function applyDestroy(
  username: string,
  event: PresenceMeetFanoutEvent & { kind: "channel-message-destroy" },
  knownChannelIds: ReadonlySet<string>,
  acl?: MeetMeshChannelAcl,
): Promise<MeetMeshApplyResult> {
  const channelId = receiveChannelId(event.channel, event.senderUsername);
  if (!acceptMeetMeshSender(channelId, event.senderUsername, knownChannelIds, acl)) {
    return "dropped";
  }
  return rewriteFromPeer(username, event.id, channelId, (current) =>
    current.authorId === event.senderUsername
      ? { ...current, body: "", deletedAt: Date.now(), previews: [], mentions: [] }
      : null,
  );
}

async function applyReactionEvent(
  username: string,
  event: PresenceMeetFanoutEvent & { kind: "channel-reaction" },
  knownChannelIds: ReadonlySet<string>,
  acl?: MeetMeshChannelAcl,
): Promise<MeetMeshApplyResult> {
  const channelId = receiveChannelId(event.channel, event.senderUsername);
  if (!acceptMeetMeshSender(channelId, event.senderUsername, knownChannelIds, acl)) {
    return "dropped";
  }
  return rewriteFromPeer(username, event.messageId, channelId, (current) =>
    applyReaction(current, event.emoji, event.senderUsername, event.on),
  );
}

/**
 * Apply one inbound Meet mesh event to the Dexie cache.
 * `call-active` is UI state (not Dexie) — the hook handles it.
 */
export async function applyMeetMeshFanoutEvent(args: {
  username: string;
  event: PresenceMeetFanoutEvent;
  knownChannelIds: ReadonlySet<string>;
  acl?: MeetMeshChannelAcl;
  /** The one bounded fallback pull (spec 5.3.1) finished: repaint. */
  onFallbackPulled?: () => void;
}): Promise<MeetMeshApplyResult> {
  const { username, event, knownChannelIds, acl, onFallbackPulled } = args;
  if (event.kind === "call-active") return "dropped";
  if (event.kind === "channel-message") {
    return applyMessage(
      username,
      event.senderUsername,
      event,
      knownChannelIds,
      acl,
      onFallbackPulled,
    );
  }
  if (event.kind === "channel-message-patch") {
    return applyPatch(username, event, knownChannelIds, acl);
  }
  if (event.kind === "channel-message-destroy") {
    return applyDestroy(username, event, knownChannelIds, acl);
  }
  return applyReactionEvent(username, event, knownChannelIds, acl);
}

function reactionIsOn(message: ChatMessage, emoji: string, authorId: string): boolean {
  return message.reactions.some((row) => row.emoji === emoji && row.authors.includes(authorId));
}

export type MeetMeshFanoutPort = {
  sendToUsernames: (usernames: readonly string[], envelope: PresenceEnvelope) => void;
  /** Throttled, content-free `check-now` (#1662). */
  sendCheckNow: (usernames: readonly string[]) => void;
  targetsFor: (channelId: string, snapshots?: readonly MeetChannel[]) => string[];
  resolveMessage: (messageId: string) => Promise<ChatMessage | undefined>;
};

/**
 * Wrap chat operations so every successful write fans out the matching preview
 * (rule 9) and a `check-now`, which replaced `channel-changed` and `notify-hint`.
 */
export function wrapMeetChatOperationsWithMesh(
  operations: MeetChatOperations,
  selfUsername: string | null | undefined,
  liveCallChannelId: string | null | undefined,
  port: MeetMeshFanoutPort,
): MeetChatOperations {
  const self = selfUsername?.trim() ?? "";
  const send = (
    channelId: string,
    envelope: PresenceEnvelope | null,
    snapshots?: readonly MeetChannel[],
  ) => {
    const targets = port.targetsFor(channelId, snapshots);
    if (envelope) port.sendToUsernames(targets, envelope);
    port.sendCheckNow(targets);
  };

  return {
    ...operations,
    sendMessage: operations.sendMessage
      ? async (channelId, body, opts) => {
          const saved = await operations.sendMessage!(channelId, body, opts);
          send(saved.channelId, {
            v: 1,
            kind: "channel-message",
            message: meetMeshChatMessageFromApp(saved),
          });
          return saved;
        }
      : undefined,
    reply: operations.reply
      ? async (parentId, body, opts) => {
          const saved = await operations.reply!(parentId, body, opts);
          send(saved.channelId, {
            v: 1,
            kind: "channel-message",
            message: meetMeshChatMessageFromApp(saved),
          });
          return saved;
        }
      : undefined,
    editMessage: operations.editMessage
      ? async (messageId, body) => {
          const saved = await operations.editMessage!(messageId, body);
          send(saved.channelId, {
            v: 1,
            kind: "channel-message-patch",
            id: saved.id,
            channel: saved.channelId,
            body: saved.body,
            editedAt: saved.editedAt ?? Date.now(),
          });
          return saved;
        }
      : undefined,
    deleteMessage: operations.deleteMessage
      ? async (messageId, opts) => {
          // Read the message first, but start the delete before awaiting it: on
          // page exit the request must leave before any IndexedDB read settles.
          const priorRead = port.resolveMessage(messageId);
          await operations.deleteMessage!(messageId, opts);
          const prior = await priorRead;
          if (prior) {
            send(prior.channelId, {
              v: 1,
              kind: "channel-message-destroy",
              id: prior.id,
              channel: prior.channelId,
            });
          }
        }
      : undefined,
    react: operations.react
      ? async (messageId, emoji) => {
          const saved = await operations.react!(messageId, emoji);
          send(
            saved.channelId,
            self
              ? {
                  v: 1,
                  kind: "channel-reaction",
                  messageId: saved.id,
                  channel: saved.channelId,
                  emoji,
                  on: reactionIsOn(saved, emoji, self),
                }
              : null,
          );
          return saved;
        }
      : undefined,
    createChannel: operations.createChannel
      ? async (input) => {
          const created = await operations.createChannel!(input);
          send(created.id, null, [created]);
          return created;
        }
      : undefined,
    patchChannel: operations.patchChannel
      ? async (channelId, patch) => {
          const updated = await operations.patchChannel!(channelId, patch);
          send(updated.id, null, [updated]);
          return updated;
        }
      : undefined,
    patchChannelShareWith: operations.patchChannelShareWith
      ? async (channelId, shareWith) => {
          const updated = await operations.patchChannelShareWith!(channelId, shareWith);
          send(updated.id, null, [updated]);
          return updated;
        }
      : undefined,
    deleteChannel: operations.deleteChannel
      ? async (channelId) => {
          await operations.deleteChannel!(channelId);
          send(channelId, null);
        }
      : undefined,
    startCall: operations.startCall
      ? async (channelId, options) => {
          await operations.startCall!(channelId, options);
          send(channelId, presenceCallActiveEnvelope(channelId, true, options?.video === false));
        }
      : undefined,
    leaveCall: operations.leaveCall
      ? async (channelId) => {
          await operations.leaveCall!(channelId);
          const target = channelId || liveCallChannelId || "";
          if (target) send(target, presenceCallActiveEnvelope(target, false));
        }
      : undefined,
  };
}
