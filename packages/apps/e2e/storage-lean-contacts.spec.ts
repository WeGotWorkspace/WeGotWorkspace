import { expect, test, type Page, type Route } from "./helpers/live-test";
import { createContactCards, destroyContactCards } from "./helpers/contacts-jmap";
import { blockReachabilityAndApi } from "./helpers/notes-live";

/**
 * Contacts in `lean` storage (#2642): the detail pass covers the first 200 cards only.
 * A card outside that window stays partial offline, unless it was opened online: opening
 * fetches the whole card and the cache keeps it.
 */

const RUN = Date.now().toString(36);
const PHONE = "+31 6 5550 4321";
/** Enough cards that some land past the 200-card window of the dev seed. */
const SEEDED = 12;

test.describe("contacts in lean storage", () => {
  test.describe.configure({ timeout: 240_000 });

  let ids: string[] = [];

  test.beforeAll(async () => {
    ids = await createContactCards(
      Array.from({ length: SEEDED }, (_, n) => ({
        "@type": "Card",
        version: "1.0",
        name: { "@type": "Name", full: `Zl${RUN}${String(n).padStart(2, "0")} Lean` },
        emails: { e1: { "@type": "EmailAddress", address: `zl${RUN}${n}@example.test` } },
        phones: { p1: { "@type": "Phone", number: PHONE } },
      })),
    );
  });

  test.afterAll(async () => {
    await destroyContactCards(ids);
  });

  /** Ids of the cards the offline store holds with their phones, which is the whole card. */
  async function cardsWithPhones(page: Page): Promise<Set<string>> {
    const list = await page.evaluate(async () => {
      const out: string[] = [];
      for (const info of await indexedDB.databases()) {
        if (!info.name?.startsWith("wgw-offline-")) continue;
        const db = await new Promise<IDBDatabase | null>((resolve) => {
          const open = indexedDB.open(info.name!);
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => resolve(null);
        });
        if (!db) continue;
        if (db.objectStoreNames.contains("contacts_cards")) {
          const rows = await new Promise<Array<{ id: string; data: string }>>((resolve) => {
            const request = db.transaction("contacts_cards").objectStore("contacts_cards").getAll();
            request.onsuccess = () =>
              resolve(request.result as Array<{ id: string; data: string }>);
            request.onerror = () => resolve([]);
          });
          for (const row of rows) if (row.data.includes('"phones"')) out.push(row.id);
        }
        db.close();
      }
      return out;
    });
    return new Set(list);
  }

  async function search(page: Page, text: string): Promise<void> {
    const box = page.getByPlaceholder("Search contacts...");
    await box.fill("");
    await box.fill(text);
  }

  const phoneField = (page: Page) => page.locator("input").and(page.locator(`[value="${PHONE}"]`));

  test("a card opened online is whole offline, one outside the window is still partial", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (localStorage.getItem("wgw.device.storagePolicy")) return;
      localStorage.setItem(
        "wgw.device.storagePolicy",
        JSON.stringify({ version: 1, profile: "own", modes: { contacts: "lean" }, budgets: {} }),
      );
    });

    // Detail requests: ContactCard/get with explicit ids that ask for phones.
    let detailRequests = 0;
    await page.route("**/api/v1/jmap", async (route: Route) => {
      const body = JSON.parse(route.request().postData() ?? "{}") as {
        methodCalls?: Array<[string, { ids?: string[] | null; properties?: string[] }, string]>;
      };
      const call = body.methodCalls?.[0];
      if (
        call?.[0] === "ContactCard/get" &&
        Array.isArray(call[1].ids) &&
        (call[1].properties ?? []).includes("phones")
      ) {
        detailRequests++;
      }
      return route.continue();
    });

    await page.goto("/contacts/all");
    await expect(page.getByRole("button", { name: "Refresh contacts" })).toBeEnabled({
      timeout: 60_000,
    });

    // Wait until detail requests stop: the count holds for several seconds.
    await expect.poll(() => detailRequests, { timeout: 120_000 }).toBeGreaterThan(0);
    for (let last = -1; last !== detailRequests; ) {
      last = detailRequests;
      await page.waitForTimeout(4_000);
    }

    const whole = await cardsWithPhones(page);
    const outside = ids.filter((id) => !whole.has(id));
    expect(outside.length, "seeded cards past the 200-card window").toBeGreaterThanOrEqual(2);
    const [opened, untouched] = outside as [string, string];

    // Open one card outside the window while online: its whole card is fetched and kept.
    const row = (id: string) => page.locator(`[data-list-item-id="${id}"]`);
    await search(page, `Zl${RUN}`);
    await row(opened).click();
    await expect(phoneField(page)).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await cardsWithPhones(page)).has(opened)).toBe(true);

    // Offline reload: the opened card is whole, the other one is partial.
    await page.reload();
    await expect(page.getByRole("button", { name: "Refresh contacts" })).toBeEnabled({
      timeout: 60_000,
    });
    await blockReachabilityAndApi(page);
    await page.reload();
    await search(page, `Zl${RUN}`);
    await row(opened).click();
    await expect(phoneField(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("not downloaded yet")).toHaveCount(0);

    await row(untouched).click();
    await expect(page.getByText("not downloaded yet")).toBeVisible({ timeout: 20_000 });
    await expect(phoneField(page)).toHaveCount(0);
  });
});
