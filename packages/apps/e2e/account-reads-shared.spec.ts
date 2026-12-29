// One UserSettings read per browser (live app, #2321, #3221). A fresh browser
// opens five apps at once; the account settings and "who am I" are one JMAP
// object (`UserSettings`, the former /settings/state and /me), the same answer
// for all of them, so the server should hear it once (a few at most: a token
// refresh or a retry may add one), not once per app bootstrap. The web app no
// longer reads GET /me at all.
import { expect, test, type Request } from "./helpers/live-test";
import { isJmapCall } from "./helpers/jmap-calls";
import { openUser, OWNER } from "./helpers/live-matrix";
import { pushConnected } from "./helpers/mesh-spy";

const APPS = ["/calendar", "/contacts", "/tasks", "/notes", "/docs"];
const LIMIT = 3;
/** Longer than `ACCOUNT_READ_MAX_AGE_MS` (60 s), the age-out the settings had before push. */
const IDLE_MS = 65_000;

/** A page's own `UserSettings/get` (the service worker's copy of the same request is skipped). */
const isSettingsRead = (request: Request) =>
  !request.serviceWorker() && isJmapCall(request, "UserSettings/get");

test.describe("Shared account reads (live app)", () => {
  test("five apps opened in a fresh browser read UserSettings once, not per app", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await openUser(browser, OWNER);
    try {
      const counts = { settings: 0, me: 0, total: 0 };
      const onRequest = (request: Request) => {
        const url = new URL(request.url());
        if (!url.pathname.startsWith("/api/v1/")) return;
        counts.total += 1;
        if (isJmapCall(request, "UserSettings/get")) counts.settings += 1;
        if (request.method() === "GET" && url.pathname === "/api/v1/me") counts.me += 1;
      };
      context.on("request", onRequest);

      const pages = await Promise.all(APPS.map(() => context.newPage()));
      await Promise.all(pages.map((page, index) => page.goto(APPS[index])));
      await Promise.all(
        pages.map((page) => page.waitForLoadState("networkidle", { timeout: 60_000 })),
      );
      await pages[0].waitForTimeout(3_000);

      console.log(`account reads: ${JSON.stringify(counts)}`);
      expect(counts.settings).toBeLessThanOrEqual(LIMIT);
      expect(counts.me).toBe(0);
      context.off("request", onRequest);
    } finally {
      await context.close();
    }
  });

  test("a profile save in one tab shows in another tab with no new UserSettings read", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await openUser(browser, OWNER);
    const first = await context.newPage();
    const second = await context.newPage();
    const nameField = first.getByRole("textbox", { name: "Display name" });
    let original = "";
    try {
      await first.goto("/settings/profile");
      await expect(nameField).toBeVisible({ timeout: 30_000 });
      original = await nameField.inputValue();
      await second.goto("/calendar");
      await Promise.all([first, second].map((p) => p.waitForLoadState("networkidle")));

      let reads = 0;
      second.on("request", (request) => {
        if (isJmapCall(request, "UserSettings/get") && !isJmapCall(request, "UserSettings/set")) {
          reads += 1;
        }
      });

      const unique = `E2E Name ${Date.now()}`;
      const saved = first.waitForResponse(
        (res) => isJmapCall(res.request(), "UserSettings/set") && res.ok(),
        { timeout: 30_000 },
      );
      await nameField.fill(unique);
      await saved;

      await second.goto("/");
      // "/" lands on the dashboard, which greets the user by the name the profile store holds.
      await expect(
        second.getByRole("heading", { level: 1, name: `, ${unique}`, exact: false }),
      ).toBeVisible({
        timeout: 30_000,
      });
      expect(reads).toBe(0);
    } finally {
      if (original !== "") {
        const restored = first.waitForResponse(
          (res) => isJmapCall(res.request(), "UserSettings/set") && res.ok(),
          { timeout: 30_000 },
        );
        await nameField.fill(original).catch(() => undefined);
        await restored.catch(() => undefined);
      }
      await context.close();
    }
  });

  test("an idle tab sends no settings read while push is healthy, and a save on another device reaches it by push", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const deviceA = await openUser(browser, OWNER);
    const deviceB = await openUser(browser, OWNER);
    const unique = `E2E Push ${Date.now()}`;
    let original = "";
    const profile = await deviceB.newPage();
    const nameField = profile.getByRole("textbox", { name: "Display name" });
    try {
      const connected = pushConnected(deviceA);
      const tab = await deviceA.newPage();
      await tab.goto("/calendar");
      await connected;
      await tab.waitForLoadState("networkidle");

      const reads: number[] = [];
      tab.on("request", (request) => {
        if (isSettingsRead(request)) reads.push(Date.now());
      });

      // Idle past the old age-out: push is healthy, so nothing reads the settings again.
      await tab.waitForTimeout(IDLE_MS);
      expect(reads).toHaveLength(0);

      // Device B saves a new display name.
      await profile.goto("/settings/profile");
      await expect(nameField).toBeVisible({ timeout: 30_000 });
      original = await nameField.inputValue();
      const saved = profile.waitForResponse(
        (res) => isJmapCall(res.request(), "UserSettings/set") && res.ok(),
        { timeout: 30_000 },
      );
      await nameField.fill(unique);
      await saved;

      // Device A, not reloaded: the UserSettings ring reads the settings once.
      await expect.poll(() => reads.length, { timeout: 30_000 }).toBe(1);

      // Settings through the app's own router (no page load) shows the new name from the kept
      // answer, with no further read.
      await tab.evaluate(() => {
        window.history.pushState({}, "", "/settings/profile");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await expect(tab.getByRole("textbox", { name: "Display name" })).toHaveValue(unique, {
        timeout: 30_000,
      });
      expect(reads).toHaveLength(1);
    } finally {
      if (original !== "") {
        const restored = profile.waitForResponse(
          (res) => isJmapCall(res.request(), "UserSettings/set") && res.ok(),
          { timeout: 30_000 },
        );
        await nameField.fill(original).catch(() => undefined);
        await restored.catch(() => undefined);
      }
      await deviceA.close();
      await deviceB.close();
    }
  });
});
