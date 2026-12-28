import { useEffect, useRef, useState, type RefObject } from "react";
import { MEET_MINI_PLAYER_LEVEL_SAMPLE_MS } from "@/meet-core/src/use-meet-speech-levels";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import {
  MEET_VISIBLE_TILES_TUNING,
  nextMeetSpeechTurn,
  type MeetSpeechTurn,
} from "@/meet-core/src/meet-visible-tiles";
import { orderMeetCallGrid } from "@/meet-core/src/meet-call-grid-order";

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * The latest person who has been speaking for at least the promotion delay
 * (the same 500 ms the visible-tiles choice uses), so a cough does not move
 * tiles around.
 */
function currentSpeaker(
  speech: Readonly<Record<string, MeetSpeechTurn>>,
  now: number,
): string | null {
  let best: string | null = null;
  let bestSince = Number.NEGATIVE_INFINITY;
  for (const [id, turn] of Object.entries(speech)) {
    if (turn.since === null || now - turn.since < MEET_VISIBLE_TILES_TUNING.promoteAfterMs)
      continue;
    if (turn.since > bestSince) {
      best = id;
      bestSince = turn.since;
    }
  }
  return best;
}

/**
 * The order of the call grid (#2815). While more people are in the call than
 * the first screen holds, the speech clock runs on every level sample so the
 * speaker moves onto the first screen.
 */
export function useMeetCallGridOrder(options: {
  remoteIds: readonly string[];
  firstScreen: number;
  /** The pinned remote, if any: always on the first screen. */
  pinnedId: string | null;
  /** Latest speech levels, updated on every sample. */
  levelsRef: RefObject<Readonly<Record<string, number>>>;
}): string[] {
  const { remoteIds, firstScreen, pinnedId, levelsRef } = options;
  const [order, setOrder] = useState<string[]>(() =>
    orderMeetCallGrid({ remoteIds, firstScreen, previous: [], keep: [], lastHeard: {} }),
  );
  const orderRef = useRef(order);
  const speechRef = useRef<Record<string, MeetSpeechTurn>>({});

  const remoteKey = remoteIds.join("|");
  const decide = () => {
    const now = Date.now();
    const ids = remoteKey ? remoteKey.split("|") : [];
    const levels = levelsRef.current ?? {};
    const speech: Record<string, MeetSpeechTurn> = {};
    const lastHeard: Record<string, number | undefined> = {};
    for (const id of ids) {
      const speaking = (levels[id] ?? 0) >= MEET_MINI_PLAYER_SPEECH_ON;
      speech[id] = nextMeetSpeechTurn(speechRef.current[id], speaking, now);
      lastHeard[id] = speech[id].last ?? undefined;
    }
    speechRef.current = speech;
    const speaker = currentSpeaker(speech, now);
    const next = orderMeetCallGrid({
      remoteIds: ids,
      firstScreen,
      previous: orderRef.current,
      keep: [pinnedId, speaker].filter((id): id is string => id !== null),
      lastHeard,
    });
    if (!sameOrder(orderRef.current, next)) {
      orderRef.current = next;
      setOrder(next);
    }
  };
  const decideRef = useRef(decide);
  decideRef.current = decide;

  useEffect(() => {
    decideRef.current();
  }, [remoteKey, firstScreen, pinnedId]);

  const crowded = remoteIds.length > firstScreen;
  useEffect(() => {
    if (!crowded) return;
    const id = window.setInterval(() => decideRef.current(), MEET_MINI_PLAYER_LEVEL_SAMPLE_MS);
    return () => window.clearInterval(id);
  }, [crowded]);

  return order;
}
