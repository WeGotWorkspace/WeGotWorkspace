import { findCachedChannelForUiId } from "@/lib/offline/meet-chat/meet-chat-read-marker";
import {
  createChatMessageIfAbsent,
  uiChatMessageForCache,
  upsertChatChannelInCache,
} from "@/lib/offline/meet-chat/meet-chat-offline-store";
import { unconfirmedStampNow } from "@/lib/offline/meet-chat/meet-chat-unconfirmed";
import { meetMeshSenderMayHint } from "@/meet-core/src/meet-mesh-fanout-targets";
import {
  meetMeshChatMessageToApp,
  meetMeshReceiveChannelId,
} from "@/meet-core/src/meet-mesh-message";
import { meetDirectMessagePrincipalId } from "@/lib/meetings/meet-direct-messages";
import type { MeetChannel } from "@/lib/models/meet-types";
import type { PresenceChannelMessage } from "@/presence-core/src/presence-types";

export type MeetMeshChannelAcl = {
  channels?: readonly MeetChannel[];
  /** The receiving user; a payload for a channel they are not a member of is dropped. */
  self?: string | null;
};

export function acceptMeetMeshChannel(
  channelId: string,
  knownChannelIds: ReadonlySet<string>,
): boolean {
  if (meetDirectMessagePrincipalId(channelId)) return true;
  return knownChannelIds.has(channelId);
}

/** Receiver already knows the channel, and sender and receiver are both on its roster. */
export function acceptMeetMeshSender(
  channelId: string,
  senderUsername: string,
  knownChannelIds: ReadonlySet<string>,
  acl?: MeetMeshChannelAcl,
): boolean {
  if (!acceptMeetMeshChannel(channelId, knownChannelIds)) return false;
  return meetMeshSenderMayHint({
    channelId,
    senderUsername,
    selfUsername: acl?.self,
    channels: acl?.channels,
  });
}

function sameUser(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * A preview is a hint (spec 5.3.1): it only ever CREATES a row, marked
 * unconfirmed until a pull from the server judges it. An id that already has a
 * row (confirmed, or an earlier preview) is left exactly as it is, so a late
 * preview cannot overwrite a message a pull already confirmed. The author must
 * be the signaling sender: a reader cannot post as someone else.
 */
export async function applyMeetMeshChatMessage(args: {
  username: string;
  senderUsername: string;
  message: PresenceChannelMessage;
  knownChannelIds: ReadonlySet<string>;
  acl?: MeetMeshChannelAcl;
}): Promise<"applied" | "dropped"> {
  const channelId = meetMeshReceiveChannelId(args.message.channelId, args.senderUsername);
  if (!acceptMeetMeshSender(channelId, args.senderUsername, args.knownChannelIds, args.acl)) {
    return "dropped";
  }
  if (!args.message.id || !sameUser(args.message.authorId, args.senderUsername)) return "dropped";
  const app = await uiChatMessageForCache(
    args.username,
    meetMeshChatMessageToApp({ ...args.message, channelId }),
  );
  const created = await createChatMessageIfAbsent(args.username, app, unconfirmedStampNow());
  if (created === "exists") return "dropped";
  if (app.authorId !== args.username) {
    const wire = await findCachedChannelForUiId(args.username, channelId);
    if (wire) {
      await upsertChatChannelInCache(args.username, {
        ...wire,
        unreadCount: (wire.unreadCount ?? 0) + 1,
      });
    }
  }
  return "applied";
}

export function meetMeshReceiveCallChannelId(channelId: string, senderUsername: string): string {
  return meetMeshReceiveChannelId(channelId, senderUsername);
}
