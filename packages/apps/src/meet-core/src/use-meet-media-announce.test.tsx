/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MeetAPIOperations } from "@/lib/models/meet-types";
import { parseMeetControlMessage } from "@/meet-core/src/meet-control-messages";
import { meetCameraGate } from "@/meet-core/src/use-meet-stopped-camera";
import { useMeetMediaAnnounce } from "@/meet-core/src/use-meet-media-announce";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

function setup(
  cameraStopped: boolean,
  share: { on: boolean; paused: boolean } = { on: false, paused: false },
) {
  const chat = vi.fn(async (_input: { text: string }) => ({}));
  const room = {
    roomCodeRef: { current: "room-1" },
    selfIdRef: { current: "self" },
    statusRef: { current: "in-call" },
    screenOnRef: { current: share.on },
    screenPausedRef: { current: share.paused },
    cameraStoppedRef: { current: cameraStopped },
  } as unknown as MeetRoomState;
  const hook = renderHook(() =>
    useMeetMediaAnnounce({
      room,
      operations: { chat } as unknown as MeetAPIOperations,
      sessionKey: () => null,
    }),
  );
  return { announce: hook.result.current, chat, room };
}

const posted = (chat: ReturnType<typeof setup>["chat"]) =>
  parseMeetControlMessage(chat.mock.calls.at(-1)?.[0].text ?? "");

describe("useMeetMediaAnnounce", () => {
  it("posts the camera as the caller says while it runs", async () => {
    const { announce, chat } = setup(false);
    await announce(true, true);
    expect(posted(chat)).toEqual({ kind: "media", mic: true, camera: true, screen: false });
  });

  it("a camera that stopped is off in every post, whoever posts (#2959)", async () => {
    const { announce, chat } = setup(true);
    // A mic toggle passes the camera toggle (still on).
    await announce(false, true);
    expect(posted(chat)).toEqual({ kind: "media", mic: false, camera: false, screen: false });
  });
});

describe("useMeetMediaAnnounce while the share is paused (#2938)", () => {
  it("keeps the pause in a post, so it does not clear what the data channel said", async () => {
    const { announce, chat } = setup(false, { on: true, paused: true });
    await announce(false, false);
    expect(posted(chat)).toEqual({
      kind: "media",
      mic: false,
      camera: false,
      screen: true,
      screenPaused: true,
    });
  });

  it("drops the pause once the share stops", async () => {
    const { announce, chat } = setup(false, { on: true, paused: true });
    await announce(true, false, false);
    expect(posted(chat)).toEqual({ kind: "media", mic: true, camera: false, screen: false });
  });

  it("posts one at a time, and reads the pause when a post goes out", async () => {
    const { announce, chat, room } = setup(false, { on: true, paused: false });
    let release: () => void = () => {};
    chat.mockImplementationOnce(
      (_input) => new Promise((resolve) => (release = () => resolve({}))),
    );
    const first = announce(true, false);
    const second = announce(true, false);
    await Promise.resolve();
    expect(chat).toHaveBeenCalledTimes(1);
    room.screenPausedRef.current = true;
    release();
    await Promise.all([first, second]);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(posted(chat)).toEqual({
      kind: "media",
      mic: true,
      camera: false,
      screen: true,
      screenPaused: true,
    });
  });
});

describe("meetCameraGate (#2959)", () => {
  it("keeps the camera closed while the admin limit blocks it or it stopped", () => {
    const blocked = { current: false };
    const stopped = { current: false };
    const gate = meetCameraGate(blocked, stopped);
    expect(gate.current).toBe(false);
    stopped.current = true;
    expect(gate.current).toBe(true);
    stopped.current = false;
    blocked.current = true;
    expect(gate.current).toBe(true);
  });
});
