import type { Dispatch, SetStateAction } from "react";
import { meetDcChatFrame, parseMeetDcMessage } from "@/lib/rtc/session/meet-data-channel";
import {
  appendMeetRoomChatLine,
  meetDataChatLine,
  type MeetChatLine,
} from "@/meet-core/src/meet-chat-line";
import {
  buildMeetControlMessage,
  parseMeetControlMessage,
} from "@/meet-core/src/meet-control-messages";

/** What a person discloses about their own mic, camera and screen (#2542). */
export type MeetMediaState = {
  mic: boolean;
  camera: boolean;
  screen?: boolean;
  /** The share is paused while the sharer's page is in the background (#2938). */
  screenPaused?: boolean;
};

/**
 * This tab's media state for one peer, on the call data channel (#2542). It
 * is the same control text the HTTP post carries, in a chat frame, so a build
 * without this receiver drops it like any control text on the channel.
 */
export function meetMediaStateFrame(
  state: MeetMediaState,
  now: number = Date.now(),
): ReturnType<typeof meetDcChatFrame> {
  const id = `ms${now.toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const text = buildMeetControlMessage({
    kind: "media",
    mic: state.mic,
    camera: state.camera,
    ...(state.screen === undefined ? {} : { screen: state.screen }),
    ...(state.screenPaused ? { screenPaused: true } : {}),
  });
  return meetDcChatFrame({ id, text, ts: now });
}

/**
 * Apply one data-channel payload to the call chat. The sender is `remoteId`
 * (the connection it arrived on). The display name comes from the roster.
 * Control text is left for HTTP: admit stays server-recorded, and a data
 * channel must not run mute or end. The one exception is `media`: a person's
 * own mic and camera state, applied to the connection it arrived on and only
 * when the caller passes `onMediaState`.
 */
export function acceptMeetDataChat(input: {
  remoteId: string;
  raw: string;
  selfPeerId: string | null;
  peerNames: ReadonlyMap<string, string>;
  setChatMessages: Dispatch<SetStateAction<MeetChatLine[]>>;
  onMediaState?: (remoteId: string, state: MeetMediaState) => void;
}): void {
  const chat = parseMeetDcMessage(input.raw);
  if (!chat || chat.text.trim() === "") return;
  const selfPeerId = input.selfPeerId;
  const control = parseMeetControlMessage(chat.text.trim());
  if (control) {
    if (control.kind !== "media" || !selfPeerId || input.remoteId === selfPeerId) return;
    input.onMediaState?.(input.remoteId, {
      mic: control.mic,
      camera: control.camera,
      ...(control.screen === undefined ? {} : { screen: control.screen }),
      ...(control.screenPaused ? { screenPaused: true } : {}),
    });
    return;
  }
  if (!selfPeerId || input.remoteId === selfPeerId) return;
  const fromName = input.peerNames.get(input.remoteId)?.trim() || "Peer";
  const line = meetDataChatLine(input.remoteId, fromName, chat, selfPeerId);
  input.setChatMessages((prev) => appendMeetRoomChatLine(prev, line));
}
