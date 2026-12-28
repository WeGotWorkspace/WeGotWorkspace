import { expect, test } from "./helpers/live-test";
import type { Tab } from "./helpers/live-matrix";
import { meshOpen } from "./helpers/mesh-spy";
import {
  firstReadAfter,
  leadRepliesInDoc,
  openDocComment,
  openWakeWorld,
  percentile,
  seenAt,
  watchForText,
  type WakeWorld,
} from "./helpers/room-wake-world";

/**
 * #2983 (Epic #2980): a document wake sent from a second tab of the same account. The lead has
 * the document open in two tabs, but only one of them holds the collab mesh. A thread write
 * from the other tab is forwarded over the tab channel to the mesh tab, which wakes the guest.
 * After the mesh tab closes, the other tab takes the mesh over and the guest is still woken.
 *
 * Run on a production preview build (APP_ENV=production). Bar as in `room-wake-apps`: the
 * guest's first bell read after the write within 1.1 s at p95, and the reply on the guest's
 * screen at most one pull later.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const ROUNDS = Number(process.env.WGW_ROOM_WAKE_ROUNDS ?? 6);
/** Past the writer's per-room throttle and the receiver's wake gap (both 2 s). */
const ROUND_GAP_MS = 4_500;
const READ_P95_MS = 1_100;
const PULL_P95_MS = 1_500;
const SEEN_MS = 20_000;

async function followerWrites(
  world: WakeWorld,
  follower: Tab,
  label: string,
): Promise<{ readMs: number; uiMs: number }[]> {
  const samples: { readMs: number; uiMs: number }[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    await follower.waitForTimeout(ROUND_GAP_MS);
    const text = `Tab reply ${label} ${world.run} ${round}`;
    await watchForText(world.guestDoc, text);
    const at = await leadRepliesInDoc(world, text, follower);
    await expect
      .poll(() => seenAt(world.guestDoc, text), { timeout: SEEN_MS, intervals: [50] })
      .not.toBeNull();
    await expect
      .poll(() => firstReadAfter(world.people.guest.reads, at), {
        timeout: SEEN_MS,
        intervals: [50],
      })
      .not.toBeNull();
    samples.push({
      readMs: firstReadAfter(world.people.guest.reads, at)! - at,
      uiMs: (await seenAt(world.guestDoc, text))! - at,
    });
  }
  return samples;
}

function expectBars(label: string, samples: { readMs: number; uiMs: number }[]): void {
  const line = `${label} (n=${samples.length}): read p95 ${percentile(
    samples.map((s) => s.readMs),
    95,
  )} ms; UI after read p95 ${percentile(
    samples.map((s) => s.uiMs - s.readMs),
    95,
  )} ms`;
  test.info().annotations.push({ type: "latency", description: line });
  console.log(`[room-wake-doc-tabs] ${line}`);
  expect(
    percentile(
      samples.map((s) => s.readMs),
      95,
    ),
    `${label}: read p95`,
  ).toBeLessThanOrEqual(READ_P95_MS);
  expect(
    percentile(
      samples.map((s) => s.uiMs - s.readMs),
      95,
    ),
    `${label}: UI after the read, p95`,
  ).toBeLessThanOrEqual(PULL_P95_MS);
}

test("a document write from the lead's tab without the mesh wakes the guest, also after the mesh tab closes", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const world = await openWakeWorld(browser);
  try {
    const tabA = world.leadDoc;
    const tabB = (await world.people.lead.context.newPage()) as Tab;
    await openDocComment(tabB, world.docPath, `Wake anchor ${world.run}`);

    // The guest's collab link to the lead is open, and exactly one lead tab holds the mesh.
    await expect
      .poll(() => meshOpen(world.guestDoc), { timeout: 120_000, intervals: [500] })
      .toBeGreaterThanOrEqual(1);
    const holder = async (): Promise<Tab | null> => {
      const [a, b] = [await meshOpen(tabA), await meshOpen(tabB)];
      if (a > 0 && b === 0) return tabA;
      if (b > 0 && a === 0) return tabB;
      return null;
    };
    await expect.poll(holder, { timeout: 120_000, intervals: [500] }).not.toBeNull();
    const meshTab = (await holder())!;
    const follower = meshTab === tabA ? tabB : tabA;
    await follower.waitForTimeout(15_000);

    expectBars("follower tab writes", await followerWrites(world, follower, "follower"));

    // The mesh tab closes; the other tab takes the mesh over and writes.
    await meshTab.close();
    await expect
      .poll(() => meshOpen(follower), { timeout: 120_000, intervals: [500] })
      .toBeGreaterThanOrEqual(1);
    await follower.waitForTimeout(15_000);

    expectBars("new mesh tab writes", await followerWrites(world, follower, "handover"));
  } finally {
    await world.close();
  }
});
