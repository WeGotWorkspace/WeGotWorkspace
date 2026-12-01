import { expect, test, type Page } from "./helpers/live-test";
import {
  hintUsers,
  linkBetween,
  linkStats,
  openCallTab,
  startCall,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";

/**
 * A tile scrolled out of view is not shown (#2461). Six people, one pinned:
 * the other tiles sit in the filmstrip, which is too short for all of them and
 * scrolls. A tile scrolled out of it reports nothing shown after the 2 s hold,
 * so that sender pauses its video to this viewer (#2464) while its audio keeps
 * flowing. Scrolling back resumes the video. Fake media, Chromium's encoder.
 */

// A short window: the filmstrip holds about three of its six tiles.
const SHORT = { width: 1280, height: 560 };

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

/** Pin a person as a mouse user does: idle tile controls appear on hover. */
async function pin(page: Page, name: string): Promise<void> {
  const button = page.getByRole("button", { name: `Pin ${name}`, exact: true }).first();
  const tile = button.locator("xpath=ancestor::div[contains(@class,'meet-peer-tile')][1]");
  await tile.scrollIntoViewIfNeeded();
  await tile.hover();
  const box = await button.boundingBox();
  if (!box) throw new Error(`no pin button for ${name}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("button", { name: `Unpin ${name}` }).first()).toBeVisible();
}

type Strip = { overflows: boolean; outside: string[] };

/**
 * Scroll the filmstrip to its start or its end (on the axis it scrolls) and
 * return the names on tiles that are then fully outside it.
 */
async function scrollStrip(page: Page, to: "start" | "end"): Promise<Strip> {
  return page.evaluate((end) => {
    const strip = document.querySelector<HTMLElement>(".meet-call-stage__share-peers");
    if (!strip) return { overflows: false, outside: [] };
    const across = strip.scrollWidth > strip.clientWidth + 4;
    const down = strip.scrollHeight > strip.clientHeight + 4;
    if (across) strip.scrollLeft = end === "end" ? strip.scrollWidth : 0;
    if (down) strip.scrollTop = end === "end" ? strip.scrollHeight : 0;
    const box = strip.getBoundingClientRect();
    const outside = [...strip.querySelectorAll<HTMLElement>(".meet-call-stage__grid-item")]
      .filter((item) => {
        const rect = item.getBoundingClientRect();
        return (
          rect.right <= box.left ||
          rect.left >= box.right ||
          rect.bottom <= box.top ||
          rect.top >= box.bottom
        );
      })
      .map((item) => item.querySelector(".meet-peer-tile__name")?.textContent?.trim() ?? "");
    return { overflows: across || down, outside };
  }, to);
}

test("a filmstrip tile scrolled out of view stops receiving video, and resumes when back", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  // Test users only: the owner account's API budget is shared with every other live spec.
  const users = await hintUsers(6);
  const channelId = await teamChannel(`e2e-scroll-${Date.now().toString(36)}`, users);
  const tabs: CallTab[] = [];
  try {
    for (const user of users) {
      tabs.push(await openCallTab(browser, user, channelId, { viewport: SHORT }));
    }
    const [viewer, ...others] = tabs as [CallTab, ...CallTab[]];
    const nameOf = (tab: CallTab) => `Hint ${users.indexOf(tab.user) + 1}`;
    await startCall(tabs);
    await expect
      .poll(
        async () =>
          (await linkStats(viewer.page)).filter((link) => link.state === "connected").length,
        { timeout: 90_000 },
      )
      .toBe(others.length);

    // Pin the first other person: everyone else moves to the filmstrip.
    const pinned = others[0]!;
    await pin(viewer.page, nameOf(pinned));

    let strip: Strip = { overflows: false, outside: [] };
    await expect
      .poll(
        async () => {
          strip = await scrollStrip(viewer.page, "end");
          return strip.outside.filter((name) => name !== nameOf(pinned)).length;
        },
        { timeout: 30_000, message: "the filmstrip scrolls a tile out of view" },
      )
      .toBeGreaterThan(0);
    const sender = others.find((tab) => tab !== pinned && strip.outside.includes(nameOf(tab)));
    if (!sender) throw new Error(`no remote among ${JSON.stringify(strip.outside)}`);
    const link = async () => {
      const pair = linkBetween(await linkStats(sender.page), await linkStats(viewer.page));
      if (!pair?.here.out || !pair.there.in) throw new Error("no media link");
      return pair;
    };

    // Out of view: after the 2 s hold the sender pauses video to this viewer.
    await expect
      .poll(async () => (await link()).here.params?.active, { timeout: 15_000 })
      .toBe(false);
    await viewer.page.waitForTimeout(1_000);
    const before = await link();
    await viewer.page.waitForTimeout(3_000);
    const after = await link();
    await test.info().attach("scrolled out", {
      body: await viewer.page.screenshot(),
      contentType: "image/png",
    });
    const videoBytes = (after.there.in?.bytes ?? 0) - (before.there.in?.bytes ?? 0);
    const audioBytes = after.there.audioBytesIn - before.there.audioBytesIn;
    // A tile that stays in view keeps its video.
    const inView = others.find(
      (tab) => tab !== pinned && tab !== sender && !strip.outside.includes(nameOf(tab)),
    );
    const visible = inView
      ? linkBetween(await linkStats(inView.page), await linkStats(viewer.page))?.here.params
      : null;
    test.info().annotations.push({
      type: "scrolled out 3 s",
      description: JSON.stringify({
        outside: strip.outside,
        sender: nameOf(sender),
        videoBytesIn: videoBytes,
        audioBytesIn: audioBytes,
        senderParams: after.here.params,
        inViewTile: inView ? { name: nameOf(inView), params: visible } : null,
      }),
    });
    expect(videoBytes, "video bytes for a tile out of view").toBeLessThan(2_000);
    expect(audioBytes, "audio bytes for a tile out of view").toBeGreaterThan(1_000);
    if (inView) expect(visible?.active, "a tile in view keeps its video").not.toBe(false);

    // Scrolled back: video resumes through the short up path.
    const back = await scrollStrip(viewer.page, "start");
    expect(back.outside).not.toContain(nameOf(sender));
    const backAt = Date.now();
    await expect
      .poll(async () => (await link()).here.params?.active, { timeout: 5_000 })
      .not.toBe(false);
    const resumed = (await link()).there.in?.framesDecoded ?? 0;
    await expect
      .poll(async () => (await link()).there.in?.framesDecoded ?? 0, { timeout: 5_000 })
      .toBeGreaterThan(resumed + 10);
    test.info().annotations.push({
      type: "scrolled back",
      description: JSON.stringify({ framesDecodedAfterMs: Date.now() - backAt }),
    });
  } finally {
    for (const tab of tabs) await tab.context.close();
  }
});
