import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { MEET_MINI_PLAYER_LEVEL_SAMPLE_MS } from "@/meet-core/src/use-meet-speech-levels";
import { MEET_MINI_PLAYER_SPEECH_ON } from "@/meet-core/src/meet-mini-player-subject";
import {
  MEET_VISIBLE_TILES_TUNING,
  nextMeetSpeechTurn,
  type MeetSpeechTurn,
} from "@/meet-core/src/meet-visible-tiles";
import { assignMeetCallPages, clampMeetCallPage } from "@/meet-core/src/meet-call-pages";

function samePages(a: readonly (readonly string[])[], b: readonly (readonly string[])[]): boolean {
  return (
    a.length === b.length &&
    a.every((page, i) => page.length === b[i]?.length && page.every((id, j) => id === b[i]?.[j]))
  );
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
 * Pages of the call grid (#2815): who sits on which page, and which page the
 * user looks at. While there is more than one page, the speech clock runs on
 * every level sample so the speaker moves onto the current page.
 */
export function useMeetCallPages(options: {
  remoteIds: readonly string[];
  perPage: number;
  /** The pinned remote, if any: always on the current page. */
  pinnedId: string | null;
  /** Latest speech levels, updated on every sample. */
  levelsRef: RefObject<Readonly<Record<string, number>>>;
}): { pages: string[][]; current: number; setCurrent: (page: number) => void } {
  const { remoteIds, perPage, pinnedId, levelsRef } = options;
  const [current, setCurrentState] = useState(0);
  const [pages, setPages] = useState<string[][]>(() =>
    assignMeetCallPages({ remoteIds, perPage, current: 0, previous: [], keep: [], lastHeard: {} }),
  );
  const pagesRef = useRef(pages);
  const speechRef = useRef<Record<string, MeetSpeechTurn>>({});

  const remoteKey = remoteIds.join("|");
  const decide = (page: number) => {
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
    const next = assignMeetCallPages({
      remoteIds: ids,
      perPage,
      current: page,
      previous: pagesRef.current,
      keep: [pinnedId, speaker].filter((id): id is string => id !== null),
      lastHeard,
    });
    if (!samePages(pagesRef.current, next)) {
      pagesRef.current = next;
      setPages(next);
    }
  };
  const decideRef = useRef(decide);
  decideRef.current = decide;
  const currentRef = useRef(current);
  currentRef.current = current;

  useEffect(() => {
    decideRef.current(currentRef.current);
  }, [remoteKey, perPage, pinnedId, current]);

  const paged = pages.length > 1;
  useEffect(() => {
    if (!paged) return;
    const id = window.setInterval(
      () => decideRef.current(currentRef.current),
      MEET_MINI_PLAYER_LEVEL_SAMPLE_MS,
    );
    return () => window.clearInterval(id);
  }, [paged]);

  const setCurrent = useCallback((page: number) => {
    setCurrentState((was) => (was === page ? was : page));
  }, []);

  return { pages, current: clampMeetCallPage(current, pages.length), setCurrent };
}
