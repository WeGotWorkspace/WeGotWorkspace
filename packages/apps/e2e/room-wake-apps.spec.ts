import { expect, test } from "./helpers/live-test";
import type { Tab } from "./helpers/live-matrix";
import {
  commentsPanel,
  firstReadAfter,
  leadCommentsOnTask,
  leadRepliesInDoc,
  openWakeWorld,
  percentile,
  seenAt,
  watchForText,
  type Person,
  type WakeWorld,
} from "./helpers/room-wake-world";

/**
 * Latency cell of #2983 (Epic #2980): the apps wake the right room after a write, so a member,
 * a guest with the document open and a Project collaborator all see a colleague's change at
 * once. Run on a production preview build (APP_ENV=production).
 *
 * - Task comments in a Project list: the lead's write wakes the Project room (collaborator)
 *   and the Team room (mate).
 * - Replies in a document comment: the lead's write wakes the document's collab room (guest).
 * - A collaborator's task comment: Project room → the lead relays it once to the Team room →
 *   the mate (#2980 Decision 5).
 *
 * Measured per change: write → the receiver's first bell read ("read"), and write → the change
 * on the receiver's screen ("UI"). The bar: read p95 ≤ 1.1 s, and the UI at most one pull later.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const ROUNDS = Number(process.env.WGW_ROOM_WAKE_ROUNDS ?? 8);
/** Past the writer's per-room throttle and the receiver's wake gap (both 2 s). */
const ROUND_GAP_MS = 4_500;
const READ_P95_MS = 1_100;
/** One pull on top of the read: the receiver's own fetch of what changed. */
const PULL_P95_MS = 1_500;
const SEEN_MS = 20_000;

type Sample = { receiver: string; kind: string; readMs: number | null; uiMs: number | null };

async function measure(
  samples: Sample[],
  kind: string,
  receivers: { name: string; person: Person; tab: Tab | null }[],
  text: string,
  write: () => Promise<number>,
): Promise<void> {
  for (const receiver of receivers) if (receiver.tab) await watchForText(receiver.tab, text);
  const at = await write();
  for (const receiver of receivers) {
    let uiMs: number | null = null;
    if (receiver.tab) {
      const tab = receiver.tab;
      await expect
        .poll(() => seenAt(tab, text), { timeout: SEEN_MS, intervals: [50] })
        .not.toBeNull();
      uiMs = (await seenAt(tab, text))! - at;
    }
    await expect
      .poll(() => firstReadAfter(receiver.person.reads, at), { timeout: SEEN_MS, intervals: [50] })
      .not.toBeNull();
    const readMs = firstReadAfter(receiver.person.reads, at)! - at;
    samples.push({ receiver: receiver.name, kind, readMs, uiMs });
  }
}

function summarize(samples: Sample[], receiver: string, kind: string): string {
  const rows = samples.filter((s) => s.receiver === receiver && s.kind === kind);
  const reads = rows.map((s) => s.readMs!).filter((ms) => ms !== null);
  const ui = rows.map((s) => s.uiMs).filter((ms): ms is number => ms !== null);
  const p = (values: number[]) =>
    values.length
      ? `p50 ${percentile(values, 50)} / p95 ${percentile(values, 95)} / max ${Math.max(...values)} ms`
      : "–";
  return `${kind} → ${receiver} (n=${rows.length}): read ${p(reads)}; UI ${p(ui)}`;
}

async function collaboratorComments(world: WakeWorld, text: string): Promise<number> {
  const tab = world.collaboratorTask;
  const done = tab.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/threads\/task\/[^/]+\/entries$/.test(new URL(response.url()).pathname),
  );
  await commentsPanel(tab).locator(".ProseMirror").click();
  await tab.keyboard.type(text);
  await tab.keyboard.press("Enter");
  expect((await done).status()).toBeLessThan(300);
  return Date.now();
}

test("a member, a guest with the document open and a collaborator see a change at once", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const world = await openWakeWorld(browser);
  try {
    const { people } = world;
    // Every browser is linked: the lead to all three, the others to the lead.
    await expect
      .poll(
        () =>
          world.leadChannel.evaluate(
            () => (window as never as { __meshSpy?: { open: number } }).__meshSpy?.open ?? 0,
          ),
        {
          timeout: 120_000,
        },
      )
      .toBeGreaterThanOrEqual(1);
    await world.leadTask.waitForTimeout(15_000);

    const samples: Sample[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      await world.leadTask.waitForTimeout(ROUND_GAP_MS);
      await measure(
        samples,
        "task comment",
        [
          { name: "mate", person: people.mate, tab: world.mateTask },
          { name: "collaborator", person: people.collaborator, tab: world.collaboratorTask },
        ],
        `Task note ${world.run} ${round}`,
        () => leadCommentsOnTask(world, `Task note ${world.run} ${round}`),
      );
      await world.leadTask.waitForTimeout(ROUND_GAP_MS);
      await measure(
        samples,
        "doc reply",
        [{ name: "guest", person: people.guest, tab: world.guestDoc }],
        `Doc reply ${world.run} ${round}`,
        () => leadRepliesInDoc(world, `Doc reply ${world.run} ${round}`),
      );
    }
    for (let round = 0; round < Math.ceil(ROUNDS / 2); round += 1) {
      await world.leadTask.waitForTimeout(ROUND_GAP_MS);
      await measure(
        samples,
        "collaborator comment (relayed)",
        [{ name: "mate", person: people.mate, tab: world.mateTask }],
        `Outside note ${world.run} ${round}`,
        () => collaboratorComments(world, `Outside note ${world.run} ${round}`),
      );
    }

    const lines = [
      summarize(samples, "mate", "task comment"),
      summarize(samples, "collaborator", "task comment"),
      summarize(samples, "guest", "doc reply"),
      summarize(samples, "mate", "collaborator comment (relayed)"),
    ];
    for (const line of lines) {
      test.info().annotations.push({ type: "latency", description: line });
      console.log(`[room-wake-apps] ${line}`);
    }
    console.log(`[room-wake-apps] samples ${JSON.stringify(samples)}`);

    for (const [receiver, kind] of [
      ["mate", "task comment"],
      ["collaborator", "task comment"],
      ["guest", "doc reply"],
      ["mate", "collaborator comment (relayed)"],
    ] as const) {
      const rows = samples.filter((s) => s.receiver === receiver && s.kind === kind);
      const reads = rows.map((s) => s.readMs!);
      expect(percentile(reads, 95), `${kind} → ${receiver}: read p95`).toBeLessThanOrEqual(
        READ_P95_MS,
      );
      const pulls = rows.map((s) => s.uiMs! - s.readMs!);
      expect(
        percentile(pulls, 95),
        `${kind} → ${receiver}: UI after the read, p95`,
      ).toBeLessThanOrEqual(PULL_P95_MS);
    }
  } finally {
    await world.close();
  }
});
