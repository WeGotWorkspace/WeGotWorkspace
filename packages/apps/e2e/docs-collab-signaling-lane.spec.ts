// A second peer reaches a settled collab room through the signaling lane (#2460).
//
// With the service worker in control it answers the room polls, and the governor
// used to hold the collab (`f_`) and presence (`p_`) polls back while they dialled:
// the data channel took 7 to 8 s to open. The lane lets them through, and the
// governor never goes into debt, so the first minute stays under the 60 requests
// per IP the host allows. `docs-collab-doorbell` neither waits for a controlling
// worker nor fails at 7 to 8 s.
import { expect, test, type Page } from "./helpers/live-test";
import { openUser, OWNER, putDoc, removeQuietly, TEAMMATE } from "./helpers/docs-matrix";
import { docsUrlForFile } from "./helpers/docs-live";
import { meshOpen, spyOnMesh } from "./helpers/mesh-spy";
import { TrafficMeter } from "./helpers/traffic-meter";

// Report the service worker's own fetches, or the meter never sees the polls.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = "1";

test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });

const CHANNEL_OPEN_MS = 4_000;
const PER_MINUTE = 60;

async function workerControls(page: Page): Promise<void> {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), undefined, {
    timeout: 30_000,
  });
}

async function typeAtEnd(page: Page, line: string): Promise<void> {
  const editor = page.locator(".ProseMirror[contenteditable='true']").first();
  await editor.waitFor({ timeout: 30_000 });
  await editor.click();
  await page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as
      | (HTMLElement & { editor?: { commands: { focus: (at: "end") => boolean } } })
      | null;
    root?.editor?.commands.focus("end");
  });
  await page.keyboard.press("Enter");
  await page.keyboard.type(line, { delay: 15 });
}

async function editorText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const root = document.querySelector(".ProseMirror") as
      | (HTMLElement & {
          editor?: {
            state: {
              doc: {
                textBetween: (from: number, to: number, sep: string) => string;
                content: { size: number };
              };
            };
          };
        })
      | null;
    const doc = root?.editor?.state.doc;
    return doc ? doc.textBetween(0, doc.content.size, "\n").replace(/\u00a0/g, " ") : "";
  });
}

test("a second peer connects to a settled collab room within 4 s and stays under 60 requests", async ({
  browser,
}) => {
  const stamp = Date.now();
  const apiPath = `/groups/team/e2e-signaling-lane-${stamp}.md`;
  const owner = await openUser(browser, OWNER);
  const teammate = await openUser(browser, TEAMMATE);
  try {
    for (const context of [owner, teammate]) await context.addInitScript(spyOnMesh);
    const a = await owner.newPage();
    const b = await teammate.newPage();
    const meter = new TrafficMeter(teammate);
    meter.name(b, "teammate");
    await workerControls(a);
    await workerControls(b);

    await putDoc(OWNER, apiPath, "# Lane\n\nShared intro.\n");
    await a.goto(docsUrlForFile(apiPath));
    await expect(a.locator(".ProseMirror")).toContainText("Shared intro.", { timeout: 30_000 });
    // Alone: the owner's room settles behind the doorbell.
    await a.waitForTimeout(5_000);

    meter.start();
    const opened = Date.now();
    await b.goto(docsUrlForFile(apiPath));
    // The page reloaded, so its spy starts again at zero.
    await expect
      .poll(() => meshOpen(b), {
        timeout: CHANNEL_OPEN_MS,
        intervals: [100],
        message: "a data channel to the owner opens within 4 s",
      })
      .toBeGreaterThan(0);

    const line = `Teammate lane ${stamp}`;
    await typeAtEnd(b, line);
    await expect
      .poll(() => editorText(a), { timeout: 20_000, message: "owner sees the line" })
      .toContain(line);

    await b.waitForTimeout(Math.max(0, 62_000 - (Date.now() - opened)));
    const report = meter.report("docs-collab-signaling-lane");
    const timeline = report.timeline as [number, string, string][];
    const polls = timeline.filter(
      ([, tab, group]) => tab === "sw" && /^GET \/rooms\/\{id\}\/events/.test(group),
    );
    // The count must include the governed polls, or it passes empty.
    expect(polls.length).toBeGreaterThan(0);
    expect(timeline.filter(([at]) => at < 60).length).toBeLessThan(PER_MINUTE);
  } finally {
    await removeQuietly(OWNER, [apiPath]);
    await Promise.all([owner.close(), teammate.close()]);
  }
});
