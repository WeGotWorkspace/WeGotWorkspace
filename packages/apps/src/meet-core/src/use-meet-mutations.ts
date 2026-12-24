import { useCallback, useEffect, type MutableRefObject } from "react";
import { useAppToast } from "@/hooks/use-app-toast";
import { createChatMessageUlid } from "@/lib/offline/meet-chat/chat-ulid";
import { sendRoomChat } from "@/lib/rtc/session/meet-room-chat";
import type { WorkspaceSession } from "@/lib/workspace/workspace-session";
import {
  meetRoomChatEchoId,
  meetRoomChatEchoText,
  type MeetChannelChatSend,
} from "@/meet-core/src/meet-channel-chat-echo";
import { buildLocalMeetChatLine } from "@/meet-core/src/meet-chat-line";
import {
  buildMeetControlMessage,
  encodeMeetKnockerName,
  isMeetRoomFullError,
} from "@/meet-core/src/meet-control-messages";
import {
  MEET_AD_HOC_RESERVATION_TTL_MS,
  meetActorPrincipal,
} from "@/lib/meetings/meet-invite-status";
import { meetLabels } from "@/meet-core/src/meet-labels";
import { sendMeetLeaveBeacon } from "@/meet-core/src/meet-leave-beacon";
import { meetJoinAlreadyEngaged } from "@/meet-core/src/meet-join-reuse";
import { createMeetPeerId, createMeetRoomCode } from "@/lib/meetings/meet-room-id";
import type { MeetCallSessionState } from "@/meet-core/src/use-meet-call-session";
import type { MeetRoomState } from "@/meet-core/src/use-meet-room-state";

export type UseMeetMutationsArgs = {
  room: MeetRoomState;
  session: MeetCallSessionState;
  canModerateKnocks: boolean;
  actingUsername?: string | null;
  leaveRef: MutableRefObject<null | ((opts?: { preserveEndedMessage?: boolean }) => Promise<void>)>;
  /**
   * True when a suite-level call store keeps the call alive across route unmounts.
   * Skips the unmount leave and the page-level handlers (owned by `MeetCallProvider`).
   */
  persistentCall?: boolean;
};

const leaveSlots = new WeakSet<Promise<void>>();

/**
 * Run `work` holding the join slot, so joins queue behind it. A join waits for the previous
 * holder first. A leave does not wait on a join (it may hang), but it does wait on an earlier
 * leave, so the slot only frees once every in-flight leave has finished its reset.
 */
async function holdJoinSlot(
  ref: { current: Promise<void> | null } | undefined,
  work: () => Promise<void>,
  waitForPrevious: boolean,
): Promise<void> {
  const slot = ref ?? { current: null };
  const previous = slot.current;
  let release = (): void => {};
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  slot.current = current;
  if (!waitForPrevious) leaveSlots.add(current);
  try {
    if (previous && (waitForPrevious || leaveSlots.has(previous)))
      await previous.catch(() => undefined);
    await work();
  } finally {
    release();
    if (slot.current === current) slot.current = null;
  }
}

/**
 * What a failed join shows and rethrows. A full room (`room_full`) gets plain
 * words; every other error passes through as thrown.
 */
function meetJoinFailure(error: unknown, fallback: string): { message: string; error: unknown } {
  if (isMeetRoomFullError(error)) {
    return {
      message: meetLabels.callFull,
      error: new Error(meetLabels.callFull, { cause: error }),
    };
  }
  return { message: error instanceof Error ? error.message : fallback, error };
}

export function useMeetMutations({
  room,
  session,
  canModerateKnocks,
  actingUsername,
  leaveRef,
  persistentCall = false,
}: UseMeetMutationsArgs) {
  const toast = useAppToast();
  const { meetRtc, operationsRef, debugRtc, ensureLocalMedia, stopLocalMedia } = session;

  const leave = useCallback(
    async (opts?: { preserveEndedMessage?: boolean }) => {
      // The call still reads as joined until the leave request is done: a join tapped
      // meanwhile waits for the leave instead of being dropped as "already in this call".
      await holdJoinSlot(
        room.joinInFlightRef,
        async () => {
          await meetRtc.leave();
          stopLocalMedia();

          room.setStatus("idle");
          room.setRoomCode(null);
          room.setSelfId(null);
          room.setStartedAt(null);
          room.resetIdleMediaDefaults();
          room.setPeers([]);
          room.setChatMessages([]);
          room.setWaitingForAdmission(false);
          room.setKnockers([]);
          if (!opts?.preserveEndedMessage) {
            room.setEndedMessage(null);
          }
          room.resetPeerMaps();
          room.roomCodeRef.current = null;
          room.selfIdRef.current = null;
        },
        false,
      );
    },
    // Room setters/refs are stable; omit the room object to avoid recreating leave every render.
    [meetRtc, stopLocalMedia],
  );
  leaveRef.current = leave;

  const sendLeaveBeacon = useCallback(() => {
    const roomCode = room.roomCodeRef.current;
    const peerId = room.selfIdRef.current;
    if (!roomCode || !peerId) return;
    sendMeetLeaveBeacon({ roomCode, peerId, sessionKey: meetRtc.getSessionKey() });
  }, [meetRtc, room.roomCodeRef, room.selfIdRef]);

  const warnIfCallActiveElsewhere = useCallback(() => {
    if (room.remoteCallActiveRef?.current) {
      toast.show(meetLabels.callActiveInAnotherTab, { severity: "info" });
    }
  }, [room.remoteCallActiveRef, toast]);

  const runSerializedJoin = useCallback(
    (work: () => Promise<void>) => holdJoinSlot(room.joinInFlightRef, work, true),
    [room.joinInFlightRef],
  );

  const joinRoom = useCallback(
    async (roomCode?: string, options?: { video?: boolean }) => {
      warnIfCallActiveElsewhere();
      if (options?.video === false) room.setVideoOn(false);
      const target = (roomCode ?? createMeetRoomCode()).trim().toLowerCase();

      await runSerializedJoin(async () => {
        if (
          meetJoinAlreadyEngaged(
            room.statusRef.current,
            room.roomCodeRef.current,
            target,
            room.waitingForAdmissionRef.current,
          )
        ) {
          debugRtc("join-room-reuse", { room: target, peerId: room.selfIdRef.current });
          return;
        }
        const peerId = createMeetPeerId(10);
        room.setError(null);
        room.setStatus("preparing");
        room.setRoomCode(target);
        room.setSelfId(peerId);
        room.selfIdRef.current = peerId;
        room.roomCodeRef.current = target;
        room.setChatMessages([]);
        room.setWaitingForAdmission(false);
        room.setKnockers([]);
        room.setEndedMessage(null);
        room.resetPeerMaps();

        try {
          debugRtc("join-room-start", { room: target, peerId });
          await ensureLocalMedia();
          await meetRtc.join({
            room: target,
            peerId,
            name: room.displayNameRef.current.trim() || "Guest",
          });
          room.setStatus("in-call");
          room.setStartedAt(Date.now());
          debugRtc("join-room-success", { room: target, peerId });
        } catch (e) {
          const failure = meetJoinFailure(e, "Could not join meeting.");
          debugRtc("join-room-failed", { room: target, peerId, message: failure.message });
          room.setStatus("failed");
          room.setError(failure.message);
          throw failure.error;
        }
      });
    },
    [debugRtc, ensureLocalMedia, meetRtc, room, runSerializedJoin, warnIfCallActiveElsewhere],
  );

  const requestJoin = useCallback(
    async (roomCode: string) => {
      const target = roomCode.trim().toLowerCase();
      if (!target) return;
      warnIfCallActiveElsewhere();

      await runSerializedJoin(async () => {
        if (
          meetJoinAlreadyEngaged(
            room.statusRef.current,
            room.roomCodeRef.current,
            target,
            room.waitingForAdmissionRef.current,
          )
        ) {
          return;
        }
        const peerId = createMeetPeerId(10);
        room.setError(null);
        room.setWaitingForAdmission(true);
        room.setStatus("preparing");
        room.setRoomCode(target);
        room.setSelfId(peerId);
        room.selfIdRef.current = peerId;
        room.roomCodeRef.current = target;
        room.setChatMessages([]);
        room.setKnockers([]);
        room.setEndedMessage(null);
        room.resetPeerMaps();

        try {
          await ensureLocalMedia();
          await meetRtc.join({
            room: target,
            peerId,
            name: encodeMeetKnockerName(room.displayNameRef.current),
          });
          if (operationsRef.current) {
            await operationsRef.current.chat({
              room: target,
              from: peerId,
              text: buildMeetControlMessage({
                kind: "knock",
                peerId,
                name: room.displayNameRef.current.trim() || "Guest",
              }),
              sessionKey: meetRtc.getSessionKey() ?? undefined,
            });
          }
          room.setStatus("waiting");
        } catch (e) {
          const failure = meetJoinFailure(e, "Could not request to join.");
          room.setStatus("failed");
          room.setError(failure.message);
          room.setWaitingForAdmission(false);
          throw failure.error;
        }
      });
    },
    [ensureLocalMedia, meetRtc, operationsRef, room, runSerializedJoin, warnIfCallActiveElsewhere],
  );

  const admitKnocker = useCallback(
    async (peerId: string) => {
      if (!canModerateKnocks) return;
      if (!operationsRef.current || !room.roomCodeRef.current || !room.selfIdRef.current) return;
      await operationsRef.current.chat({
        room: room.roomCodeRef.current,
        from: room.selfIdRef.current,
        text: buildMeetControlMessage({ kind: "admit", peerId }),
        sessionKey: meetRtc.getSessionKey() ?? undefined,
      });
      room.setKnockers((prev) => prev.filter((entry) => entry.id !== peerId));
    },
    [canModerateKnocks, meetRtc, operationsRef, room],
  );

  const denyKnocker = useCallback(
    async (peerId: string) => {
      if (!canModerateKnocks) return;
      if (!operationsRef.current || !room.roomCodeRef.current || !room.selfIdRef.current) return;
      await operationsRef.current.chat({
        room: room.roomCodeRef.current,
        from: room.selfIdRef.current,
        text: buildMeetControlMessage({ kind: "deny", peerId }),
        sessionKey: meetRtc.getSessionKey() ?? undefined,
      });
      room.setKnockers((prev) => prev.filter((entry) => entry.id !== peerId));
    },
    [canModerateKnocks, meetRtc, operationsRef, room],
  );

  const mutePeer = useCallback(
    async (peerId: string, muted = true) => {
      if (!canModerateKnocks) return;
      if (!operationsRef.current || !room.roomCodeRef.current || !room.selfIdRef.current) return;
      if (peerId === room.selfIdRef.current) return;
      const kind = muted ? "mute" : "unmute";
      try {
        await operationsRef.current.chat({
          room: room.roomCodeRef.current,
          from: room.selfIdRef.current,
          text: buildMeetControlMessage({ kind, peerId }),
          sessionKey: meetRtc.getSessionKey() ?? undefined,
        });
        meetRtc.sendPollPoke(peerId);
        const name = room.peerNamesRef.current.get(peerId)?.trim() || "participant";
        toast.show(
          muted ? meetLabels.mutedParticipant(name) : meetLabels.unmutedParticipant(name),
          { severity: "info" },
        );
      } catch (e) {
        toast.showError(
          e instanceof Error
            ? e.message
            : muted
              ? meetLabels.couldNotMuteParticipant
              : meetLabels.couldNotUnmuteParticipant,
        );
      }
    },
    [canModerateKnocks, meetRtc, operationsRef, room, toast],
  );

  const endCallForAll = useCallback(async () => {
    if (!operationsRef.current || !room.roomCodeRef.current || !room.selfIdRef.current) {
      await leave();
      return;
    }
    try {
      await operationsRef.current.chat({
        room: room.roomCodeRef.current,
        from: room.selfIdRef.current,
        text: buildMeetControlMessage({
          kind: "end",
          by: room.displayNameRef.current.trim() || "Host",
        }),
        sessionKey: meetRtc.getSessionKey() ?? undefined,
      });
      meetRtc.broadcastPollPoke();
    } catch {
      // Continue with local leave even if broadcast fails.
    }
    await leave();
  }, [leave, meetRtc, operationsRef, room]);

  /**
   * Guests only ever see room lines, so the room copy goes out right away,
   * beside the channel write and never behind it. It carries the client ULID
   * that write saves under, which is how members recognize their own copy.
   */
  const sendChat = useCallback(
    async (body: string, channelSend?: MeetChannelChatSend) => {
      const text = body.trim();
      if (!text) return;
      const me = room.selfIdRef.current;
      const roomCode = room.roomCodeRef.current;
      if (!me || !roomCode) return;

      const echoId = meetRoomChatEchoId(channelSend?.echoId) ?? createChatMessageUlid();
      const sentAt = Date.now();
      const localLine = {
        ...buildLocalMeetChatLine(me, room.displayNameRef.current.trim() || "You", text, sentAt),
        clientId: echoId,
      };
      room.setChatMessages((prev) => [...prev, localLine]);
      // The saved channel row takes over from the optimistic line. A save that
      // fails, returns nothing, or never settles leaves the line in place.
      const saved = channelSend?.saved
        ? channelSend.saved.then(
            (row) => {
              if (row) {
                room.setChatMessages((prev) => prev.filter((line) => line.id !== localLine.id));
              }
              return row;
            },
            () => null,
          )
        : Promise.resolve(null);

      const operations = operationsRef.current;
      if (!operations) return;
      try {
        await sendRoomChat({
          dataPath: { sendRoomChat: (message) => meetRtc.sendRoomChat(message) },
          message: { id: echoId, text, ts: sentAt },
          postHttp: () =>
            operations.chat({
              room: roomCode,
              from: me,
              text: meetRoomChatEchoText(echoId, text),
              sessionKey: meetRtc.getSessionKey() ?? undefined,
            }),
        });
      } catch (e) {
        // A saved channel row still reaches members; only a message that landed
        // nowhere is worth taking back off the screen.
        if (await saved) return;
        room.setChatMessages((prev) => prev.filter((line) => line.id !== localLine.id));
        toast.showError(e instanceof Error ? e.message : meetLabels.couldNotSendMessage);
      }
    },
    [meetRtc, operationsRef, room, toast],
  );

  const startMeeting = useCallback(async () => {
    const target = createMeetRoomCode();
    const reserve = operationsRef.current?.reserveRoom;
    const username = actingUsername?.trim();
    if (reserve && username) {
      await reserve({
        room: target,
        ownerPrincipal: meetActorPrincipal(username),
        expiresAt: new Date(Date.now() + MEET_AD_HOC_RESERVATION_TTL_MS).toISOString(),
      });
    }
    await joinRoom(target);
  }, [actingUsername, joinRoom, operationsRef]);

  // With a suite-level call store the call survives route unmounts; page-level
  // leave behavior (beforeunload/pagehide) is owned by MeetCallProvider instead.
  useEffect(() => {
    if (persistentCall) return;
    return () => {
      void leaveRef.current?.();
    };
  }, [leaveRef, persistentCall]);

  useEffect(() => {
    if (persistentCall) return;
    const isMeetingActive =
      room.status === "in-call" || room.status === "preparing" || room.status === "waiting";
    if (!isMeetingActive) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [persistentCall, room.status]);

  useEffect(() => {
    if (persistentCall) return;
    const onPageHide = () => {
      const active = room.statusRef.current === "in-call" || room.statusRef.current === "waiting";
      if (!active) return;
      sendLeaveBeacon();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [persistentCall, room.statusRef, sendLeaveBeacon]);

  return {
    joinRoom,
    leave,
    requestJoin,
    admitKnocker,
    denyKnocker,
    mutePeer,
    endCallForAll,
    sendChat,
    startMeeting,
    sendLeaveBeacon,
  };
}

export type MeetMutationsState = ReturnType<typeof useMeetMutations>;

export function meetCanModerateKnocks(session: WorkspaceSession): boolean {
  return Boolean(session.user.username?.trim() || session.user.email?.trim());
}
