/**
 * Which remote people sit on which page of the call grid (#2815). Each page
 * holds at most `perPage` people (the device's tile budget); the user swipes
 * between pages. Tiles on other pages are out of view, so their senders
 * pause video to this viewer (#2464).
 *
 * People keep their place: the order of the last assignment carries over,
 * and newcomers join at the end. The speaker and the pinned person are always
 * on the page the user looks at: each takes the place of the person on that
 * page who was heard least recently, who moves to the speaker's old place.
 */

export type MeetCallPagesInput = {
  /** Remote people in join order. */
  remoteIds: readonly string[];
  /** Most people per page. */
  perPage: number;
  /** The page the user looks at. */
  current: number;
  /** The last assignment; empty at the start. */
  previous: readonly (readonly string[])[];
  /** Always on the current page, in this order of claim: the pinned person, the speaker. */
  keep: readonly string[];
  /** When each person was last heard speaking (ms). */
  lastHeard: Readonly<Record<string, number | undefined>>;
};

function chunk(ids: readonly string[], size: number): string[][] {
  const pages: string[][] = [];
  for (let start = 0; start < ids.length; start += size) pages.push(ids.slice(start, start + size));
  return pages;
}

/** The page index to use for `current` with this many pages. */
export function clampMeetCallPage(current: number, pageCount: number): number {
  if (pageCount <= 0) return 0;
  return Math.min(pageCount - 1, Math.max(0, Math.floor(current)));
}

export function assignMeetCallPages(input: MeetCallPagesInput): string[][] {
  const perPage = Math.max(1, Math.floor(input.perPage));
  const present = new Set(input.remoteIds);
  const seq = input.previous.flat().filter((id) => present.has(id));
  const placed = new Set(seq);
  for (const id of input.remoteIds) {
    if (!placed.has(id)) {
      seq.push(id);
      placed.add(id);
    }
  }
  if (seq.length === 0) return [];

  const pageCount = Math.ceil(seq.length / perPage);
  const current = clampMeetCallPage(input.current, pageCount);
  const start = current * perPage;
  const end = Math.min(seq.length, start + perPage);
  const keep = [...new Set(input.keep)].filter((id) => present.has(id));
  const kept = new Set(keep);
  const heard = (id: string) => input.lastHeard[id] ?? Number.NEGATIVE_INFINITY;

  for (const id of keep) {
    const from = seq.indexOf(id);
    if (from >= start && from < end) continue;
    // The person on this page heard least recently; the last such on a tie.
    let victim = -1;
    for (let index = start; index < end; index += 1) {
      const candidate = seq[index] as string;
      if (kept.has(candidate)) continue;
      if (victim < 0 || heard(candidate) <= heard(seq[victim] as string)) victim = index;
    }
    if (victim < 0) continue;
    seq[from] = seq[victim] as string;
    seq[victim] = id;
  }
  return chunk(seq, perPage);
}
