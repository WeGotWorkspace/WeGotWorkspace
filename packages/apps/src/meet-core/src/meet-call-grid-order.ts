/**
 * The order of the call grid (#2815): one scrolling grid, everyone a tile.
 * The first `firstScreen` places are what the grid shows before any scroll
 * (the device's tile budget, what fits the stage).
 *
 * People keep their place: the last order carries over, and newcomers join
 * at the end. The pinned person and the speaker are always on the first
 * screen: each takes the place of the person there who was heard least
 * recently, who moves to their old place.
 */

export type MeetCallGridOrderInput = {
  /** Remote people in join order. */
  remoteIds: readonly string[];
  /** Places on the first screen. */
  firstScreen: number;
  /** The last order; empty at the start. */
  previous: readonly string[];
  /** Always on the first screen, in this order of claim: the pinned person, the speaker. */
  keep: readonly string[];
  /** When each person was last heard speaking (ms). */
  lastHeard: Readonly<Record<string, number | undefined>>;
};

export function orderMeetCallGrid(input: MeetCallGridOrderInput): string[] {
  const firstScreen = Math.max(1, Math.floor(input.firstScreen));
  const present = new Set(input.remoteIds);
  const seq = input.previous.filter((id) => present.has(id));
  const placed = new Set(seq);
  for (const id of input.remoteIds) {
    if (!placed.has(id)) {
      seq.push(id);
      placed.add(id);
    }
  }
  const end = Math.min(seq.length, firstScreen);
  const keep = [...new Set(input.keep)].filter((id) => present.has(id));
  const kept = new Set(keep);
  const heard = (id: string) => input.lastHeard[id] ?? Number.NEGATIVE_INFINITY;

  for (const id of keep) {
    const from = seq.indexOf(id);
    if (from < end) continue;
    // The person on the first screen heard least recently; the last such on a tie.
    let victim = -1;
    for (let index = 0; index < end; index += 1) {
      const candidate = seq[index] as string;
      if (kept.has(candidate)) continue;
      if (victim < 0 || heard(candidate) <= heard(seq[victim] as string)) victim = index;
    }
    if (victim < 0) continue;
    seq[from] = seq[victim] as string;
    seq[victim] = id;
  }
  return seq;
}
