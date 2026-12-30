import { describe, expect, it } from "vitest";
import { meetRoomChatEchoText } from "@/meet-core/src/meet-channel-chat-echo";
import {
  appendMeetRoomChatLine,
  meetPollChatLine,
  mergeMeetRoomChatIntoChannel,
  type MeetChatLine,
} from "@/meet-core/src/meet-chat-line";
import type { ChatMessage } from "@/lib/models/meet-types";
import { buildMeetControlMessage } from "@/meet-core/src/meet-control-messages";
import {
  acceptMeetDataChat,
  meetMediaStateFrame,
  type MeetMediaState,
} from "@/meet-core/src/meet-data-chat";
import { parseMeetDcMessage } from "@/lib/rtc/session/meet-data-channel";

const CLIENT_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

function apply(
  raw: string,
  names: ReadonlyMap<string, string>,
  remoteId = "peer-2",
  onMediaState?: (remoteId: string, state: MeetMediaState) => void,
): MeetChatLine[] {
  let lines: MeetChatLine[] = [];
  acceptMeetDataChat({
    remoteId,
    raw,
    selfPeerId: "self-1",
    peerNames: names,
    setChatMessages: (value) => {
      lines = typeof value === "function" ? value(lines) : value;
    },
    onMediaState,
  });
  return lines;
}

describe("acceptMeetDataChat", () => {
  it("names the sender from the connection and the roster", () => {
    const lines = apply(
      JSON.stringify({
        t: "chat",
        id: CLIENT_ID,
        text: " hello ",
        ts: 10,
        from: "forged",
        name: "Mallory",
      }),
      new Map([["peer-2", "Ada"]]),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      fromPeerId: "peer-2",
      fromName: "Ada",
      body: "hello",
      clientId: CLIENT_ID,
      isSelf: false,
    });
    expect(lines[0]?.id).not.toBe(CLIENT_ID);
    expect(lines[0]?.channelMessageId).toBe(CLIENT_ID);
  });

  it("hides the data-channel copy once the channel row is saved", () => {
    const [line] = apply(
      JSON.stringify({ t: "chat", id: CLIENT_ID, text: "hello", ts: 10 }),
      new Map([["peer-2", "Ada"]]),
    );
    const saved: ChatMessage = {
      id: CLIENT_ID,
      channelId: "chat-test",
      authorId: "user-1",
      authorName: "Ada",
      body: "hello",
      createdAt: 1,
      reactions: [],
      mentions: [],
      previews: [],
    };
    expect(line).toBeDefined();
    expect(mergeMeetRoomChatIntoChannel([saved], [line!], "chat-test")).toEqual([saved]);
  });

  it("dedupes the later HTTP copy on sender and ULID, not on the id alone", () => {
    const first = apply(
      JSON.stringify({ t: "chat", id: CLIENT_ID, text: "hello", ts: 10 }),
      new Map([["peer-2", "Ada"]]),
    );
    const withHttp = appendMeetRoomChatLine(
      first,
      meetPollChatLine("peer-2", "Ada", meetRoomChatEchoText(CLIENT_ID, "hello"), "self-1"),
    );
    expect(withHttp).toHaveLength(1);

    const otherPeer = appendMeetRoomChatLine(
      withHttp,
      meetPollChatLine("peer-3", "Bea", meetRoomChatEchoText(CLIENT_ID, "other"), "self-1"),
    );
    expect(otherPeer.map((line) => line.fromPeerId)).toEqual(["peer-2", "peer-3"]);
  });

  it("does not run admit or mute that arrives on the data channel", () => {
    const admit = apply(
      JSON.stringify({
        t: "chat",
        id: CLIENT_ID,
        text: buildMeetControlMessage({ kind: "admit", peerId: "self-1" }),
        ts: 10,
      }),
      new Map([["peer-2", "Ada"]]),
    );
    const mute = apply(
      JSON.stringify({
        t: "chat",
        id: "01ARZ3NDEKTSV4RRFFQ69G5FAW",
        text: buildMeetControlMessage({ kind: "mute", peerId: "self-1" }),
        ts: 11,
      }),
      new Map([["peer-2", "Ada"]]),
    );
    expect(admit).toEqual([]);
    expect(mute).toEqual([]);
  });
});

describe("media state on the data channel (#2542)", () => {
  function media(raw: string, remoteId = "peer-2") {
    const seen: Array<[string, MeetMediaState]> = [];
    const lines = apply(raw, new Map([["peer-2", "Ada"]]), remoteId, (id, state) =>
      seen.push([id, state]),
    );
    return { seen, lines };
  }

  function controlFrame(text: string): string {
    return JSON.stringify({ t: "chat", id: CLIENT_ID, text, ts: 10 });
  }

  it("builds a chat frame the channel parser accepts, with the media control text", () => {
    const frame = meetMediaStateFrame({ mic: true, camera: false, screen: true }, 1000);
    const parsed = parseMeetDcMessage(JSON.stringify(frame));
    expect(parsed?.ts).toBe(1000);
    expect(parsed?.text).toBe(
      buildMeetControlMessage({ kind: "media", mic: true, camera: false, screen: true }),
    );
  });

  it("applies media state to the connection it arrived on, never to chat", () => {
    const { seen, lines } = media(
      JSON.stringify(meetMediaStateFrame({ mic: false, camera: true, screen: false })),
    );
    expect(seen).toEqual([["peer-2", { mic: false, camera: true, screen: false }]]);
    expect(lines).toEqual([]);
  });

  it("keeps a media frame without screen free of a screen field", () => {
    const { seen } = media(
      controlFrame(buildMeetControlMessage({ kind: "media", mic: true, camera: true })),
    );
    expect(seen).toEqual([["peer-2", { mic: true, camera: true }]]);
  });

  it("carries a paused share to the connection it arrived on (#2938)", () => {
    const { seen } = media(
      JSON.stringify(
        meetMediaStateFrame({ mic: true, camera: false, screen: true, screenPaused: true }),
      ),
    );
    expect(seen).toEqual([
      ["peer-2", { mic: true, camera: false, screen: true, screenPaused: true }],
    ]);
  });

  it("ignores control text other than media state", () => {
    const controls = [
      buildMeetControlMessage({ kind: "mute", peerId: "self-1" }),
      buildMeetControlMessage({ kind: "unmute", peerId: "self-1" }),
      buildMeetControlMessage({ kind: "end", by: "Mallory" }),
      buildMeetControlMessage({ kind: "admit", peerId: "self-1" }),
      buildMeetControlMessage({ kind: "deny", peerId: "self-1" }),
      buildMeetControlMessage({ kind: "knock", peerId: "k-1", name: "Mallory" }),
    ];
    for (const text of controls) {
      const { seen, lines } = media(controlFrame(text));
      expect(seen).toEqual([]);
      expect(lines).toEqual([]);
    }
  });

  it("drops media state that claims to come from this tab", () => {
    const { seen } = media(
      JSON.stringify(meetMediaStateFrame({ mic: true, camera: true })),
      "self-1",
    );
    expect(seen).toEqual([]);
  });
});
