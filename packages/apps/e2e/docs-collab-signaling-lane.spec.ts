// A second peer reaches a settled collab room through the signaling lane (#2460).
//
// With the service worker in control it answers the room polls, and the governor
// used to hold the collab (`f_`) and presence (`p_`) polls back while they dialled:
// the data channel took 7 to 8 s to open. The lane lets them through, and the
// governor never goes into debt, so the first minute stays under the 60 requests
// per IP the host allows. `docs-collab-doorbell` neither waits for a controlling
// worker nor fails at 7 to 8 s.
//
// A peer that died without its leave stays on the roster. Its dial rides the lane
// only while fresh (#2460), so the room polls stay within `STALE_ROOM_POLLS`. The
// total is logged, not asserted: the presence room's 20 s fast cadence for an
// unlinked peer (#2156) keeps it over 60 with or without the lane.
import { expect, test, type Browser, type Page } from "./helpers/live-test";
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
/** Room polls in the first minute with a stale peer on the roster (main: 22 to 24). */
const STALE_ROOM_POLLS = 20;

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
      (HTMLElement & { editor?: { commands: { focus: (at: "end") => boolean } } }) | null;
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

/**
 * The owner sits in a settled room; the teammate opens the doc and must link
 * within 4 s, and keep its first minute under the host's per-IP limit. With
 * `stale`, a third peer (the owner's phone) was in the room and died without its
 * leave, so the teammate also finds a roster entry that never answers (#2460).
 */
type PhoneJoin = {
  url: string;
  headers: Record<string, string>;
  joined: { peerId?: string; sessionKey?: string };
};

async function joinSettledRoom(browser: Browser, stale: boolean): Promise<void> {
  const stamp = Date.now();
  const apiPath = `/groups/team/e2e-signaling-lane-${stamp}.md`;
  const owner = await openUser(browser, OWNER);
  const teammate = await openUser(browser, TEAMMATE);
  const phone = stale ? await openUser(browser, OWNER) : null;
  const phoneJoins: PhoneJoin[] = [];
  try {
    for (const context of [owner, teammate]) await context.addInitScript(spyOnMesh);
    await teammate.addInitScript(() => {});
    const a = await owner.newPage();
    const b = await teammate.newPage();
    const meter = new TrafficMeter(teammate);
    meter.name(b, "teammate");
    await workerControls(a);
    await workerControls(b);

    await putDoc(OWNER, apiPath, "# Lane\n\nShared intro.\n");
    await a.goto(docsUrlForFile(apiPath));
    await expect(a.locator(".ProseMirror")).toContainText("Shared intro.", { timeout: 30_000 });

    if (phone) {
      // The phone is in the Team's presence room, not in this document's room.
      await phone.addInitScript(spyOnMesh);
      phone.on("response", (response) => {
        const request = response.request();
        const path = new URL(request.url()).pathname;
        if (request.method() !== "POST" || !/\/rooms\/[^/]+\/participants$/.test(path)) return;
        void Promise.all([request.allHeaders(), response.json().catch(() => null)]).then(
          ([headers, joined]: [
            Record<string, string>,
            { peerId?: string; sessionKey?: string } | null,
          ]) => {
            if (joined?.peerId) phoneJoins.push({ url: request.url(), headers, joined });
          },
        );
      });
      const c = await phone.newPage();
      await workerControls(c);
      await expect
        .poll(() => meshOpen(c), { timeout: 30_000, message: "the phone links to the owner" })
        .toBeGreaterThan(0);
      // The phone dies: no leave reaches the server, so it stays on the roster.
      await phone.route("**/participants/**", (route) =>
        route.request().method() === "DELETE" ? route.abort() : route.fallback(),
      );
      await phone.setOffline(true);
      await phone.close();
    }
    // The owner's room settles behind the doorbell.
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
    const report = meter.report(`docs-collab-signaling-lane${stale ? "-stale" : ""}`);
    const timeline = report.timeline as [number, string, string][];
    const polls = timeline.filter(
      ([at, tab, group]) => at < 60 && tab === "sw" && /^GET \/rooms\/\{id\}\/events/.test(group),
    );
    const total = timeline.filter(([at]) => at < 60).length;
    console.log(`[lane] stale=${stale} room polls=${polls.length} total=${total}`);
    // The count must include the governed polls, or it passes empty.
    expect(polls.length).toBeGreaterThan(0);
    if (stale) expect(polls.length).toBeLessThanOrEqual(STALE_ROOM_POLLS);
    else expect(total).toBeLessThan(PER_MINUTE);
  } finally {
    await removeQuietly(OWNER, [apiPath]);
    // Send the leave the dead phone never sent, so its ghost does not hold the Team's
    // presence room at the fast poll for the specs that run after this one.
    for (const { url, headers, joined } of phoneJoins) {
      const room = decodeURIComponent(new URL(url).pathname.split("/").at(-2) ?? "");
      await owner.request
        .delete(`${url}/${encodeURIComponent(joined.peerId ?? "")}`, {
          headers: {
            authorization: headers.authorization ?? "",
            "content-type": "application/json",
          },
          data: { room, ...(joined.sessionKey ? { sessionKey: joined.sessionKey } : {}) },
        })
        .catch(() => undefined);
    }
    await Promise.all([owner.close(), teammate.close(), phone?.close()]);
  }
}

test("a second peer connects to a settled collab room within 4 s and stays under 60 requests", async ({
  browser,
}) => {
  await joinSettledRoom(browser, false);
});

test("a stale peer on the roster does not slow the join, and its dial leaves the lane", async ({
  browser,
}) => {
  await joinSettledRoom(browser, true);
});
