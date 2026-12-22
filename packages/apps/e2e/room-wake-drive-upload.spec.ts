import type { Browser, BrowserContext } from "./helpers/live-test";
import { expect, test } from "./helpers/live-test";
import type { Tab } from "./helpers/live-matrix";
import { api, openUser } from "./helpers/live-matrix";
import { meshOpen, recordPushRequests, spyOnMesh } from "./helpers/mesh-spy";
import { collaboratorWorld, ok, openGuest } from "./helpers/project-collaborators";
import { firstReadAfter, percentile, seenAt, watchForText } from "./helpers/room-wake-world";

/**
 * #2983 (Epic #2980): a Drive upload through the UI's queue wakes the Team and Project rooms of
 * the folder it lands in. The lead uploads files into the Project's Drive folder with the upload
 * picker (the queue, not a direct `uploadFiles` call); the mate has the folder open and sees each
 * file within the wake latency, without waiting for a bell interval.
 *
 * Run on a production preview build (APP_ENV=production). Bar as in `room-wake-apps`: the mate's
 * first bell read after the upload finished within 1.1 s at p95, the file listed one pull later.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const ROUNDS = Number(process.env.WGW_ROOM_WAKE_ROUNDS ?? 6);
/** Past the writer's per-room throttle and the receiver's wake gap (both 2 s). */
const ROUND_GAP_MS = 4_500;
const READ_P95_MS = 1_100;
const PULL_P95_MS = 1_500;
const SEEN_MS = 20_000;

function folderUrl(driveFolderPath: string): string {
  const path = `Groups${driveFolderPath.replace(/\/+$/, "").slice("/groups".length)}`;
  return `/drive?view=folder&path=${encodeURIComponent(path)}`;
}

async function openFolder(tab: Tab, url: string): Promise<void> {
  await tab.goto(url);
  await expect(tab.locator('input[type="file"][aria-label="Upload files"]')).toBeAttached({
    timeout: 30_000,
  });
  await expect(tab.getByText("Loading folder…")).toHaveCount(0, { timeout: 30_000 });
  // The folder listing is written to the offline cache just after it paints.
  await tab.waitForTimeout(3_000);
}

/** Channels open on either tab: one tab per browser is the presence leader and holds the mesh. */
async function meshOn(a: Tab, b: Tab): Promise<number> {
  return a === b ? meshOpen(a) : (await meshOpen(a)) + (await meshOpen(b));
}

async function openChannel(context: BrowserContext, channelId: string): Promise<Tab> {
  const tab = (await context.newPage()) as Tab;
  await tab.goto(`/meet/channels/${encodeURIComponent(channelId)}`);
  return tab;
}

async function uploadRounds(browser: Browser, receiver: "mate" | "collaborator"): Promise<void> {
  const world = await collaboratorWorld();
  const full = (await ok(api(world.lead, "GET", `/projects/${world.project.id}`))) as {
    resources: { driveFolderPath: string; channelId: string };
  };
  const url = folderUrl(full.resources.driveFolderPath);
  const leadContext = await openUser(browser, world.lead);
  // The mate holds the Team room; the collaborator holds only the Project room.
  const mateContext =
    receiver === "mate"
      ? await openUser(browser, world.mate)
      : await openGuest(browser, world.guest);
  try {
    for (const context of [leadContext, mateContext]) await context.addInitScript(spyOnMesh);
    const mateReads = recordPushRequests(mateContext);
    const leadTab = (await leadContext.newPage()) as Tab;
    const mateTab = (await mateContext.newPage()) as Tab;
    await openFolder(leadTab, url);
    await openFolder(mateTab, url);

    // A Project collaborator is not in the Team room: both sides hold the Project room through
    // its channel, as in `room-wake-apps`.
    const leadMesh =
      receiver === "mate" ? leadTab : await openChannel(leadContext, full.resources.channelId);
    const mateMesh =
      receiver === "mate" ? mateTab : await openChannel(mateContext, full.resources.channelId);
    // The lead is linked to the receiver's room, and the receiver to the lead.
    await expect
      .poll(() => meshOn(leadTab, leadMesh), { timeout: 120_000, intervals: [500] })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(() => meshOn(mateTab, mateMesh), { timeout: 120_000, intervals: [500] })
      .toBeGreaterThanOrEqual(1);
    await leadTab.waitForTimeout(15_000);

    const samples: { readMs: number; uiMs: number }[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      await leadTab.waitForTimeout(ROUND_GAP_MS);
      const name = `wake-${world.run}-${round}.txt`;
      await watchForText(mateTab, name);
      // The queue finishes a file with the FileNode write that creates it.
      const done = leadTab.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          !new URL(response.url()).pathname.includes("/upload") &&
          (response.request().postData() ?? "").includes("FileNode/set") &&
          (response.request().postData() ?? "").includes(name),
        { timeout: 60_000 },
      );
      await leadTab.locator('input[type="file"][aria-label="Upload files"]').setInputFiles({
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(`wake upload ${name}`),
      });
      expect((await done).status()).toBeLessThan(300);
      const at = Date.now();
      if (receiver === "mate") {
        await expect
          .poll(() => seenAt(mateTab, name), { timeout: SEEN_MS, intervals: [50] })
          .not.toBeNull();
      }
      await expect
        .poll(() => firstReadAfter(mateReads, at), { timeout: SEEN_MS, intervals: [50] })
        .not.toBeNull();
      const readMs = firstReadAfter(mateReads, at)! - at;
      samples.push({
        readMs,
        uiMs: receiver === "mate" ? (await seenAt(mateTab, name))! - at : readMs,
      });
    }

    const reads = samples.map((s) => s.readMs);
    const pulls = samples.map((s) => s.uiMs - s.readMs);
    const line = `drive upload → ${receiver} (n=${samples.length}): read p95 ${percentile(reads, 95)} ms; UI after read p95 ${percentile(pulls, 95)} ms`;
    test.info().annotations.push({ type: "latency", description: line });
    console.log(`[room-wake-drive-upload] ${line}`);
    expect(percentile(reads, 95), `drive upload → ${receiver}: read p95`).toBeLessThanOrEqual(
      READ_P95_MS,
    );
    // A collaborator's Drive listing has no FileNode feed for the Project folder yet, so only the
    // wake (the read) is asserted for them; the Team mate also sees the file.
    if (receiver === "mate") {
      expect(
        percentile(pulls, 95),
        `drive upload → ${receiver}: UI after the read, p95`,
      ).toBeLessThanOrEqual(PULL_P95_MS);
    }
  } finally {
    await Promise.all([leadContext.close(), mateContext.close()]).catch(() => {});
  }
}

test("a Drive upload from the queue wakes a Team mate who has the Project folder open", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  await uploadRounds(browser, "mate");
});

test("a Drive upload from the queue wakes a Project collaborator who has the folder open", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  await uploadRounds(browser, "collaborator");
});
