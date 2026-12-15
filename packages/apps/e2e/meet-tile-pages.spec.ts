import { expect, test, type Page } from "./helpers/live-test";
import { api, OWNER } from "./helpers/live-matrix";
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
 * The call grid in pages (#2815). Ten people. A phone-width viewer shows four
 * remote tiles per page (plus itself on page one); the rest are one swipe
 * away. A tile on another page is out of view, so its sender pauses video to
 * the viewer (#2464) and resumes when the user swipes there. Someone who
 * talks moves onto the page the user looks at. A desktop-width viewer shows
 * everyone on one page, or pages again when its tile count is lowered.
 *
 * Each tab's microphone is a tone the test turns on and off, so the test, not
 * Chromium's periodic fake beep, decides who speaks.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const LANDSCAPE = { width: 844, height: 390 };
/** The other nine after joining: phone-sized, so each pages too and the machine keeps up. */
const OTHER = { width: 390, height: 700 };
const OVERRIDE_KEY = "wgw.dev.meetVisibleTiles";
const OVERRIDE_EVENT = "wgw:meet-visible-tiles-override";

function toneMicrophone(): void {
  const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const gains: GainNode[] = [];
  (window as unknown as { __talk: (on: boolean) => void }).__talk = (on) => {
    for (const gain of gains) gain.gain.value = on ? 0.6 : 0;
  };
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    const stream = await original(constraints);
    if (!constraints?.audio) return stream;
    const context = new AudioContext();
    void context.resume();
    const tone = context.createOscillator();
    tone.frequency.value = 220;
    const gain = context.createGain();
    gain.gain.value = 0;
    const out = context.createMediaStreamDestination();
    tone.connect(gain).connect(out);
    tone.start();
    gains.push(gain);
    for (const track of stream.getAudioTracks()) {
      stream.removeTrack(track);
      track.stop();
    }
    for (const track of out.stream.getAudioTracks()) stream.addTrack(track);
    return stream;
  };
}

/**
 * Four cores on every tab: below the relay tree's eight (#2562), so no tab
 * offers to relay and each sender feeds the viewer directly. The direct link
 * then shows what the view report does; a relay keeps its uplift whatever it
 * shows itself, which is the relay tree's business, not the grid's.
 */
function fourCores(): void {
  Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => 4 });
}

async function talk(tab: CallTab, on: boolean): Promise<void> {
  await tab.page.evaluate((value) => {
    (window as unknown as { __talk?: (on: boolean) => void }).__talk?.(value);
  }, on);
}

type Grid = {
  pages: string[][];
  current: number;
  perPage: number;
  budget: number;
  device: string;
  dots: number;
  /** Tiles on the page shown that do not sit wholly inside the stage. */
  clipped: number;
};

/** Names on each page of the grid, the page shown, and the tiles-per-page numbers. */
async function grid(page: Page): Promise<Grid> {
  return page.evaluate(() => {
    const body = document.querySelector<HTMLElement>(".meet-call-stage__body");
    const scroller = document.querySelector<HTMLElement>(".meet-call-pages__scroller");
    return {
      pages: [...document.querySelectorAll(".meet-call-pages__page")].map((list) =>
        [...list.querySelectorAll(".meet-peer-tile__name")].map(
          (node) => node.textContent?.trim() ?? "",
        ),
      ),
      current: Number(scroller?.dataset.currentPage ?? -1),
      perPage: Number(body?.dataset.tilesPerPage ?? 0),
      budget: Number(body?.dataset.tileBudget ?? 0),
      device: body?.dataset.device ?? "",
      dots: document.querySelectorAll(".meet-call-pages__dot").length,
      clipped: (() => {
        const shown = scroller?.querySelector(
          `.meet-call-pages__page[data-page="${scroller.dataset.currentPage}"]`,
        );
        if (!scroller || !shown) return 0;
        const box = scroller.getBoundingClientRect();
        return [...shown.querySelectorAll(".meet-call-stage__grid-item")].filter((item) => {
          const tile = item.getBoundingClientRect();
          return (
            tile.top < box.top - 1 ||
            tile.bottom > box.bottom + 1 ||
            tile.left < box.left - 1 ||
            tile.right > box.right + 1
          );
        }).length;
      })(),
    };
  });
}

/** Swipe the grid to a page, as a finger would end up: one snap point. */
async function showPage(page: Page, index: number): Promise<void> {
  await page.evaluate((to) => {
    const scroller = document.querySelector<HTMLElement>(".meet-call-pages__scroller");
    scroller?.scrollTo({ left: to * scroller.clientWidth, behavior: "instant" });
  }, index);
  await expect.poll(async () => (await grid(page)).current).toBe(index);
}

/** Narrow the viewer to a phone and close what covers the stage there. */
async function toPhone(page: Page): Promise<void> {
  await page.setViewportSize(PHONE);
  for (let i = 0; i < 3; i += 1) {
    const box = await page
      .getByRole("button", { name: "New meeting" })
      .first()
      .boundingBox()
      .catch(() => null);
    if (!box || box.x < 0) break;
    // The channel drawer opens over the stage; tap its scrim.
    await page.mouse.click(PHONE.width - 10, PHONE.height / 2);
    await page.waitForTimeout(800);
  }
  const closeChat = page.getByRole("button", { name: "Close chat" }).filter({ visible: true });
  if (await closeChat.count()) await closeChat.first().click();
  await expect(page.locator(".meet-call-stage__body")).toHaveAttribute("data-device", "phone");
}

async function setOverride(page: Page, value: number | null): Promise<void> {
  await page.evaluate(
    ([key, event, tiles]) => {
      if (tiles === null) localStorage.removeItem(key as string);
      else localStorage.setItem(key as string, String(tiles));
      window.dispatchEvent(new Event(event as string));
    },
    [OVERRIDE_KEY, OVERRIDE_EVENT, value] as const,
  );
}

async function setRoomCap(value: string): Promise<void> {
  const res = await api(OWNER, "PUT", "/admin/settings", { values: { meet_max_peers: value } });
  if (res.status >= 300) throw new Error(`room cap ${res.status} ${JSON.stringify(res.json)}`);
}

async function shot(page: Page, name: string): Promise<void> {
  // Every tile of the page shown is on screen: none runs off the stage.
  expect((await grid(page)).clipped, `${name}: tiles off the stage`).toBe(0);
  await test.info().attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("ten people page by the tile budget; off-page tiles get no video; a speaker comes to you", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const hints = await hintUsers(9);
  const team = `e2e-pages-${Date.now().toString(36)}`;
  const channelId = await teamChannel(team, [OWNER, ...hints]);
  const tabs: CallTab[] = [];
  // Ten people must fit whatever the instance default is.
  await setRoomCap("12");
  try {
    for (const user of [OWNER, ...hints]) {
      const tab = await openCallTab(browser, user, channelId, { viewport: DESKTOP });
      await tab.context.addInitScript(toneMicrophone);
      await tab.context.addInitScript(fourCores);
      await tab.page.reload();
      tabs.push(tab);
    }
    const [viewer, ...others] = tabs as [CallTab, ...CallTab[]];
    const name = (tab: CallTab) => `Hint ${hints.indexOf(tab.user) + 1}`;
    const byName = (who: string) => others.find((tab) => name(tab) === who)!;
    const sendsTo = async (from: CallTab) =>
      linkBetween(await linkStats(from.page), await linkStats(viewer.page))?.here.params?.active;
    const budgets: Array<{ at: string; budget: number; perPage: number; device: string }> = [];
    const note = async (at: string) => {
      const now = await grid(viewer.page);
      budgets.push({ at, budget: now.budget, perPage: now.perPage, device: now.device });
      return now;
    };

    // Join at full width (a phone-width page opens the channel drawer over
    // the Join button), then narrow the others so the machine keeps up.
    await startCall(tabs);
    for (const tab of others) await tab.page.setViewportSize(OTHER);
    await expect
      .poll(
        async () =>
          (await linkStats(viewer.page)).filter((link) => link.state === "connected").length,
        { timeout: 120_000 },
      )
      .toBe(others.length);

    await expect
      .poll(async () => (await grid(viewer.page)).pages.flat().length, { timeout: 60_000 })
      .toBe(10);
    // What the live budget chose on this machine (ten call tabs share its
    // CPU, so it may well be below a real laptop's): recorded, not asserted.
    await note("desktop, live budget");
    // The layout itself: nine remote tiles per page (a laptop's start, and the
    // desktop stage limit) put everyone on one page.
    await setOverride(viewer.page, 9);
    await expect.poll(async () => (await grid(viewer.page)).pages.length).toBe(1);
    const desktop = await note("desktop, nine per page");
    expect(desktop.pages[0]).toHaveLength(10);
    expect(desktop.dots).toBe(0);
    await viewer.page.waitForTimeout(3_000);
    await shot(viewer.page, "desktop-one-page");

    // Phone width: four remote tiles per page, three pages, dots under the grid.
    await setOverride(viewer.page, null);
    await toPhone(viewer.page);
    await note("phone, live budget");
    // The phone stage limit; pinned, so a budget that fell on this busy machine
    // does not change the page sizes the test checks.
    await setOverride(viewer.page, 4);
    await expect.poll(async () => (await grid(viewer.page)).pages.length).toBe(3);
    const phone = await note("phone");
    expect(phone.perPage).toBe(4);
    expect(phone.pages.map((list) => list.length)).toEqual([5, 4, 1]);
    expect(phone.dots).toBe(3);
    await showPage(viewer.page, 0);
    await viewer.page.waitForTimeout(3_000);
    await shot(viewer.page, "phone-page-1");

    // A tile on page two is out of view: its sender pauses video to the viewer.
    const onPageOne = byName(phone.pages[0]!.find((who) => who.startsWith("Hint"))!);
    const onPageTwo = byName(phone.pages[1]![0]!);
    await expect
      .poll(() => sendsTo(onPageTwo), { timeout: 15_000, message: "off-page sender pauses" })
      .toBe(false);
    expect(await sendsTo(onPageOne), "a tile on the page shown keeps its video").not.toBe(false);
    const link = async () =>
      linkBetween(await linkStats(onPageTwo.page), await linkStats(viewer.page));
    const before = await link();
    await viewer.page.waitForTimeout(3_000);
    const after = await link();
    const offPageVideoBytes = (after?.there.in?.bytes ?? 0) - (before?.there.in?.bytes ?? 0);
    expect(offPageVideoBytes, "video bytes for an off-page tile in 3 s").toBeLessThan(2_000);

    // Swipe to page two: that video resumes, and the tile on page one pauses.
    const swipedAt = Date.now();
    await showPage(viewer.page, 1);
    await expect.poll(() => sendsTo(onPageTwo), { timeout: 10_000 }).not.toBe(false);
    const resumedFrames = (await link())?.there.in?.framesDecoded ?? 0;
    await expect
      .poll(async () => (await link())?.there.in?.framesDecoded ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(resumedFrames + 10);
    const resumeMs = Date.now() - swipedAt;
    await expect.poll(() => sendsTo(onPageOne), { timeout: 15_000 }).toBe(false);
    await viewer.page.waitForTimeout(2_000);
    await shot(viewer.page, "phone-page-2");

    // Someone on page one talks: they move onto page two, where the user looks.
    const speaker = onPageOne;
    await talk(speaker, true);
    await expect
      .poll(async () => (await grid(viewer.page)).pages[1], { timeout: 10_000 })
      .toContain(name(speaker));
    const withSpeaker = await grid(viewer.page);
    expect(withSpeaker.pages[1]).toHaveLength(4);
    expect(withSpeaker.pages.flat()).toHaveLength(10);
    await expect.poll(() => sendsTo(speaker), { timeout: 10_000 }).not.toBe(false);
    await viewer.page.waitForTimeout(2_000);
    await shot(viewer.page, "phone-page-2-speaker");
    await talk(speaker, false);

    // The other page indicator Wouter can pick: "+N" instead of dots.
    await viewer.page.evaluate(() => localStorage.setItem("wgw.dev.meetPageIndicator", "count"));
    await setOverride(viewer.page, 4);
    await expect(viewer.page.locator(".meet-call-pages__more")).toBeVisible();
    await shot(viewer.page, "phone-page-2-plus-n");
    await showPage(viewer.page, 0);
    await viewer.page.waitForTimeout(2_000);
    await shot(viewer.page, "phone-page-1-plus-n");
    await viewer.page.evaluate(() => localStorage.removeItem("wgw.dev.meetPageIndicator"));

    // Landscape phone: what fits the short stage, up to one more column.
    await setOverride(viewer.page, null);
    await viewer.page.setViewportSize(LANDSCAPE);
    await viewer.page.waitForTimeout(3_000);
    await note("landscape phone, live budget and fit");
    await shot(viewer.page, "phone-landscape-page-1");

    // Desktop again, with the tile count lowered to four: it pages the same way.
    await viewer.page.setViewportSize(DESKTOP);
    await setOverride(viewer.page, 4);
    await expect.poll(async () => (await grid(viewer.page)).pages.length).toBe(3);
    await showPage(viewer.page, 0);
    await viewer.page.waitForTimeout(3_000);
    await shot(viewer.page, "desktop-four-per-page-1");
    await showPage(viewer.page, 1);
    await viewer.page.waitForTimeout(3_000);
    await shot(viewer.page, "desktop-four-per-page-2");
    await setOverride(viewer.page, null);
    await note("desktop again, live budget");
    const trace = await viewer.page.evaluate(
      () => (window as unknown as { __wgwMeetTileBudget?: unknown[] }).__wgwMeetTileBudget ?? [],
    );

    test.info().annotations.push({
      type: "pages",
      description: JSON.stringify({
        desktop: desktop.pages,
        phone: phone.pages,
        withSpeaker: withSpeaker.pages,
        offPage: { name: name(onPageTwo), videoBytesIn3s: offPageVideoBytes },
        resumeAfterSwipeMs: resumeMs,
        budgets,
      }),
    });
    test.info().annotations.push({ type: "budget trace", description: JSON.stringify(trace) });
    await test.info().attach("budget-trace.json", {
      body: JSON.stringify(trace, null, 2),
      contentType: "application/json",
    });
  } finally {
    await closeTabs(tabs);
    await setRoomCap("");
    await removeTeam(team);
  }
});

/**
 * Delete the test's Team, with its channels: every Team left behind adds
 * channels that each of the ten tabs loads on the next run.
 */
async function removeTeam(team: string): Promise<void> {
  await api(OWNER, "DELETE", `/admin/groups/${team}`).catch(() => undefined);
}

/**
 * Leave the call before closing: a tab closed mid-call keeps its member in
 * the call on the server for a while, and the next test's Meet button waits.
 */
async function closeTabs(tabs: readonly CallTab[]): Promise<void> {
  for (const tab of tabs) {
    await tab.page
      .getByRole("button", { name: "Leave" })
      .first()
      .click({ timeout: 3_000 })
      .catch(() => undefined);
  }
  for (const tab of tabs) await tab.context.close();
}

/** Frames drawn by the `<video>` of a named tile (`getVideoPlaybackQuality`), or null. */
async function drawnFrames(page: Page, who: string): Promise<number | null> {
  return page.evaluate((target) => {
    for (const tile of document.querySelectorAll(".meet-call-stage__body .meet-peer-tile")) {
      if (tile.querySelector(".meet-peer-tile__name")?.textContent?.trim() !== target) continue;
      const video = tile.querySelector("video");
      return video?.getVideoPlaybackQuality?.().totalVideoFrames ?? null;
    }
    return null;
  }, who);
}

test("with the relay tree on, an off-page sender costs no decode or draw", async ({ browser }) => {
  test.setTimeout(480_000);
  const hints = await hintUsers(9);
  const team = `e2e-pages-relay-${Date.now().toString(36)}`;
  const channelId = await teamChannel(team, [OWNER, ...hints]);
  const tabs: CallTab[] = [];
  await setRoomCap("12");
  try {
    for (const user of [OWNER, ...hints]) {
      const tab = await openCallTab(browser, user, channelId, { viewport: DESKTOP });
      await tab.context.addInitScript(toneMicrophone);
      await tab.page.reload();
      tabs.push(tab);
    }
    const [viewer, ...others] = tabs as [CallTab, ...CallTab[]];
    const name = (tab: CallTab) => `Hint ${hints.indexOf(tab.user) + 1}`;
    await startCall(tabs).catch(async (error: unknown) => {
      await shot(viewer.page, "relay-tree-start-failed");
      throw error;
    });
    for (const tab of others) await tab.page.setViewportSize(OTHER);
    await expect
      .poll(
        async () =>
          (await linkStats(viewer.page)).filter((link) => link.state === "connected").length,
        { timeout: 120_000 },
      )
      .toBe(others.length);
    await toPhone(viewer.page);
    await setOverride(viewer.page, 4);
    await expect.poll(async () => (await grid(viewer.page)).pages.length).toBe(3);
    await showPage(viewer.page, 0);
    // Let the tree plan and the off-page holds run out.
    await viewer.page.waitForTimeout(20_000);

    const offPage = (await grid(viewer.page)).pages.slice(1).flat();
    const measure = async () =>
      Promise.all(
        others
          .filter((tab) => offPage.includes(name(tab)))
          .map(async (tab) => {
            const pair = linkBetween(await linkStats(tab.page), await linkStats(viewer.page));
            return {
              name: name(tab),
              active: pair?.here.params?.active ?? null,
              bytes: pair?.there.in?.bytes ?? 0,
              decoded: pair?.there.in?.framesDecoded ?? 0,
              drawn: await drawnFrames(viewer.page, name(tab)),
            };
          }),
      );
    const before = await measure();
    await viewer.page.waitForTimeout(3_000);
    const after = await measure();
    const rows = after.map((row) => {
      const was = before.find((b) => b.name === row.name)!;
      return {
        name: row.name,
        senderActive: row.active,
        videoBytesIn3s: row.bytes - was.bytes,
        framesDecodedIn3s: row.decoded - was.decoded,
        framesDrawnIn3s: row.drawn === null || was.drawn === null ? null : row.drawn - was.drawn,
      };
    });
    test.info().annotations.push({ type: "off-page senders", description: JSON.stringify(rows) });
    await shot(viewer.page, "relay-tree-phone-page-1");
    for (const row of rows) {
      if (row.senderActive === false) {
        // Not relayed through this viewer: paused, as without the tree.
        expect(row.videoBytesIn3s, `${row.name}: paused sender`).toBeLessThan(2_000);
      } else {
        // This viewer relays them for others: bytes keep coming, but nothing
        // is decoded or drawn here while the tile is off page.
        expect(row.framesDecodedIn3s, `${row.name}: decoded off page`).toBeLessThan(5);
        expect(row.framesDrawnIn3s ?? 0, `${row.name}: drawn off page`).toBeLessThan(5);
      }
    }
  } finally {
    await closeTabs(tabs);
    await setRoomCap("");
    await removeTeam(team);
  }
});

/** Names on the stage, the tiles that play video, and whether an audio-only bucket shows. */
async function stageTiles(page: Page): Promise<{ named: string[]; audioOnly: number }> {
  return page.evaluate(() => {
    const body = document.querySelector(".meet-call-stage__body");
    const named = [...(body?.querySelectorAll(".meet-peer-tile__name") ?? [])].map(
      (node) => node.textContent?.trim() ?? "",
    );
    return {
      named: [...new Set(named)].sort(),
      audioOnly: body?.querySelectorAll(".meet-audio-only").length ?? 0,
    };
  });
}

test("everyone with the camera on gets a video tile, in the grid and beside a pin", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const hints = await hintUsers(7);
  const team = `e2e-pages-cam-${Date.now().toString(36)}`;
  const channelId = await teamChannel(team, [OWNER, ...hints]);
  const tabs: CallTab[] = [];
  await setRoomCap("12");
  try {
    for (const user of [OWNER, ...hints]) {
      const tab = await openCallTab(browser, user, channelId, { viewport: DESKTOP });
      await tab.context.addInitScript(fourCores);
      await tab.page.reload();
      tabs.push(tab);
    }
    const [viewer, ...others] = tabs as [CallTab, ...CallTab[]];
    await startCall(tabs);
    for (const tab of others) await tab.page.setViewportSize(OTHER);
    await expect
      .poll(
        async () =>
          (await linkStats(viewer.page)).filter((link) => link.state === "connected").length,
        { timeout: 120_000 },
      )
      .toBe(others.length);
    await toPhone(viewer.page);
    const everyone = ["Admin", ...hints.map((_, index) => `Hint ${index + 1}`)].sort();

    // The grid: eight people with the camera on, all on video, some a swipe away.
    await viewer.page.waitForTimeout(5_000);
    await test.info().attach("phone-camera-on-grid", {
      body: await viewer.page.screenshot(),
      contentType: "image/png",
    });
    const inGrid = await stageTiles(viewer.page);
    expect(inGrid.audioOnly, "no audio-only bucket in the grid").toBe(0);
    expect(inGrid.named, "a tile for everyone in the grid").toEqual(everyone);

    // Pin one: the filmstrip holds everyone else and scrolls; still no audio only.
    await viewer.page.getByRole("button", { name: "Pin Hint 1" }).first().click({ force: true });
    await viewer.page.waitForTimeout(5_000);
    await test.info().attach("phone-camera-on-pinned", {
      body: await viewer.page.screenshot(),
      contentType: "image/png",
    });
    const besidePin = await stageTiles(viewer.page);
    expect(besidePin.audioOnly, "no audio-only bucket beside a pin").toBe(0);
    expect(besidePin.named, "a tile for everyone beside a pin").toEqual(everyone);
  } finally {
    await closeTabs(tabs);
    await setRoomCap("");
    await removeTeam(team);
  }
});
