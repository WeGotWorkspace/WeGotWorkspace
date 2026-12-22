import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/live-test";
import {
  admitFirstKnocker,
  createAdHocRoom,
  joinMeetRoom,
  meetLobby,
  openGuest,
  openSignedInHost,
  waitForInCall,
} from "./helpers/meet-guest-chat";
import { inboundAudioBytes, tapPeerConnections } from "./helpers/meet-video-stats";
import { tilePlays } from "./helpers/meet-relay-tree";

/**
 * Joining with the mic and the camera both off (#2951). A guest turns both off
 * in the lobby and knocks. The join must be receive-only, without asking the
 * browser for media, and turning the mic or the camera on afterwards must
 * reach the other person.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("guest joins receive-only with mic and camera off, then turns both on", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const host = await openSignedInHost(browser);
  const guest = await openGuest(browser);
  await host.context.addInitScript(tapPeerConnections);
  await guest.context.addInitScript(tapPeerConnections);
  await guest.context.addInitScript(countGetUserMedia);

  try {
    if (!host.accessToken) throw new Error("Host login did not return a token.");
    const room = await createAdHocRoom(host.page, host.accessToken);
    await joinMeetRoom(host.page, room);
    await waitForInCall(host.page);

    await guest.page.goto(`/meet/meetings/${room}`);
    await guest.page.getByLabel("Your name").fill("Ada");
    // Both off in the lobby, then join with that choice.
    await guest.page.getByRole("button", { name: "Disable audio" }).click();
    await guest.page.getByRole("button", { name: "Enable audio" }).waitFor();
    await guest.page.getByRole("button", { name: "Disable video" }).click();
    await guest.page.getByRole("button", { name: "Enable video" }).waitFor();
    const askedBefore = await getUserMediaCalls(guest.page);

    await guest.page.getByRole("button", { name: "Knock to join" }).click();
    await expect(meetLobby(host.page)).toBeVisible();
    await admitFirstKnocker(host.page);
    await waitForInCall(guest.page);

    expect(await getUserMediaCalls(guest.page), "no getUserMedia for a join with nothing on").toBe(
      askedBefore,
    );
    await expect(guest.page.getByRole("button", { name: "Enable audio" })).toBeVisible();
    await expect(guest.page.getByRole("button", { name: "Enable video" })).toBeVisible();
    // Receive-only: the guest sees the host's video and hears the host.
    await expect.poll(() => tilePlays(guest.page, "Admin", "any"), { timeout: 60_000 }).toBe(true);
    await expect.poll(() => audioArrives(guest.page), { timeout: 30_000 }).toBe(true);

    // Mic on: it opens now, and the host starts to receive it.
    const hostHeardBefore = await inboundAudioBytes(host.page);
    await guest.page.getByRole("button", { name: "Enable audio" }).click();
    await guest.page.getByRole("button", { name: "Disable audio" }).waitFor();
    await expect
      .poll(async () => (await inboundAudioBytes(host.page)) - hostHeardBefore, {
        timeout: 30_000,
        message: "the host receives the guest's mic",
      })
      .toBeGreaterThan(5_000);

    // Camera on: the host sees the guest's video.
    await guest.page.getByRole("button", { name: "Enable video" }).click();
    await guest.page.getByRole("button", { name: "Disable video" }).waitFor();
    await expect.poll(() => tilePlays(host.page, "Ada", "any"), { timeout: 30_000 }).toBe(true);

    expect(await getUserMediaCalls(guest.page), "mic and camera each opened once").toBe(
      askedBefore + 2,
    );
  } finally {
    await host.context.close();
    await guest.context.close();
  }
});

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

async function getUserMediaCalls(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __gumCalls?: number }).__gumCalls ?? 0);
}

async function audioArrives(page: Page): Promise<boolean> {
  const before = await inboundAudioBytes(page);
  await page.waitForTimeout(1_000);
  return (await inboundAudioBytes(page)) > before;
}
