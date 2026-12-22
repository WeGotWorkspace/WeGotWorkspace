import { expect, test } from "./helpers/live-test";
import { OWNER, TEAMMATE } from "./helpers/live-matrix";
import {
  clickCallButton,
  inboundAudioBytes,
  openCallTab,
  teamChannel,
  type CallTab,
} from "./helpers/meet-video-stats";
import { cameraOff, deleteTeam, tilePlays } from "./helpers/meet-relay-tree";

/**
 * Joining with the mic and the camera both off (#2951). A tab keeps its mic and
 * camera choice when it leaves, so the next Join has nothing to open. It must
 * join receive-only, without asking the browser for media, and turning the mic
 * or the camera on afterwards must reach the other person.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("joins receive-only with mic and camera off, then turns both on", async ({ browser }) => {
  test.setTimeout(240_000);
  const group = `e2e-media-off-${Date.now().toString(36)}`;
  const channelId = await teamChannel(group, [TEAMMATE]);
  const tabs: CallTab[] = [];

  try {
    const host = await openCallTab(browser, OWNER, channelId);
    tabs.push(host);
    const guest = await openCallTab(browser, TEAMMATE, channelId, {
      beforeOpen: (context) => context.addInitScript(countGetUserMedia),
    });
    tabs.push(guest);

    await clickCallButton(host, "Meet");
    await clickCallButton(guest, "Join");
    await expect.poll(() => tilePlays(guest.page, "Admin", "any"), { timeout: 60_000 }).toBe(true);

    // Both off, leave, and join again with that choice.
    await guest.page.getByRole("button", { name: "Disable audio" }).click();
    await guest.page.getByRole("button", { name: "Enable audio" }).waitFor();
    await cameraOff(guest.page);
    await guest.page.getByRole("button", { name: "Leave" }).click();
    const askedBefore = await getUserMediaCalls(guest);
    await clickCallButton(guest, "Join");

    expect(await getUserMediaCalls(guest), "no getUserMedia for a join with nothing on").toBe(
      askedBefore,
    );
    await expect(guest.page.getByRole("button", { name: "Enable audio" })).toBeVisible();
    await expect(guest.page.getByRole("button", { name: "Enable video" })).toBeVisible();
    // Receive-only: the guest sees the host's video and hears the host.
    await expect.poll(() => tilePlays(guest.page, "Admin", "any"), { timeout: 60_000 }).toBe(true);
    await expect.poll(() => audioArrives(guest), { timeout: 30_000 }).toBe(true);
    await expect(tile(host, "Member").locator(".meet-peer-tile__fill")).toBeVisible({
      timeout: 30_000,
    });

    // Mic on: it opens now, and the host starts to receive it.
    const hostHeardBefore = await guestAudioOnHost(host);
    await guest.page.getByRole("button", { name: "Enable audio" }).click();
    await guest.page.getByRole("button", { name: "Disable audio" }).waitFor();
    await expect
      .poll(async () => (await guestAudioOnHost(host)) - hostHeardBefore, {
        timeout: 30_000,
        message: "the host receives the guest's mic",
      })
      .toBeGreaterThan(5_000);

    // Camera on: the host sees the guest's video.
    await guest.page.getByRole("button", { name: "Enable video" }).click();
    await guest.page.getByRole("button", { name: "Disable video" }).waitFor();
    await expect.poll(() => tilePlays(host.page, "Member", "any"), { timeout: 30_000 }).toBe(true);

    expect(await getUserMediaCalls(guest), "mic and camera each opened once").toBe(askedBefore + 2);
  } finally {
    for (const tab of tabs) await tab.context.close();
    await deleteTeam(group);
  }
});

function tile(tab: CallTab, name: string) {
  return tab.page
    .locator(".meet-peer-tile")
    .filter({ has: tab.page.locator(".meet-peer-tile__name", { hasText: name }) })
    .first();
}

function countGetUserMedia(): void {
  const devices = navigator.mediaDevices;
  if (!devices) return;
  const native = devices.getUserMedia.bind(devices);
  const state = window as unknown as { __gumCalls: number };
  state.__gumCalls = 0;
  devices.getUserMedia = (constraints?: MediaStreamConstraints) => {
    state.__gumCalls += 1;
    return native(constraints);
  };
}

async function getUserMediaCalls(tab: CallTab): Promise<number> {
  return tab.page.evaluate(() => (window as unknown as { __gumCalls?: number }).__gumCalls ?? 0);
}

async function audioArrives(tab: CallTab): Promise<boolean> {
  const before = await inboundAudioBytes(tab.page);
  await tab.page.waitForTimeout(1_000);
  return (await inboundAudioBytes(tab.page)) > before;
}

/** Audio bytes the host received over every link (only the guest is in the call). */
async function guestAudioOnHost(host: CallTab): Promise<number> {
  return inboundAudioBytes(host.page);
}
