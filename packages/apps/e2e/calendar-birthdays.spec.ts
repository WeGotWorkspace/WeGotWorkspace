import { expect, test, type Page } from "./helpers/live-test";
import {
  contactsJmap,
  CONTACTS_E2E_USER,
  createContactCards,
  destroyContactCards,
} from "./helpers/contacts-jmap";
import { pushConnected, signedInContext, tokenFor } from "./helpers/notifications-live";

/**
 * #2934: the Birthdays calendar reads the Contacts offline cache.
 *
 * In a browser that never opened Contacts, Calendar starts the shared, paced Contacts
 * first download itself; the lean pages carry `anniversaries`, so a birthday on the
 * server shows as an all-day card. A change from another client reaches the open
 * Calendar through the live inbound sync and the cache-changed topic, with no reload.
 * The card is read-only, and Home lists it on its day.
 */

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

const BIRTH_YEAR = 1990;

function iso(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function birthday(date: Date) {
  return {
    b1: {
      "@type": "Anniversary",
      kind: "birth",
      date: {
        "@type": "PartialDate",
        year: BIRTH_YEAR,
        month: date.getMonth() + 1,
        day: date.getDate(),
      },
    },
  };
}

/** The birthday card for `cardId` on `day`: its key is `birthday:{day}:{cardId}`. */
const birthdayCard = (page: Page, day: string, cardId: string) =>
  page.locator(`event-card[data-event-id="birthday:${day}:${cardId}"]`);

const anyBirthdayCard = (page: Page, cardId: string) =>
  page.locator(`event-card[data-event-id^="birthday:"][data-event-id$=":${cardId}"]`);

/**
 * Changes the card's birthday the way the Contacts app does: under the anniversary's own
 * id, which the server assigned. A new key would add a second birthday next to it.
 */
async function setBirthday(cardId: string, date: Date | null): Promise<void> {
  const [[, got]] = await contactsJmap([
    [
      "ContactCard/get",
      { accountId: CONTACTS_E2E_USER, ids: [cardId], properties: ["anniversaries"] },
      "g",
    ],
  ]);
  const current = (got.list as Array<{ anniversaries?: Record<string, unknown> }>)[0];
  const [key] = Object.keys(current?.anniversaries ?? {});
  const anniversaries = date ? { [key ?? "b1"]: birthday(date).b1 } : null;
  const [[, result]] = await contactsJmap([
    [
      "ContactCard/set",
      { accountId: CONTACTS_E2E_USER, update: { [cardId]: { anniversaries } } },
      "u",
    ],
  ]);
  expect(Object.keys(result.updated ?? {}), JSON.stringify(result.notUpdated)).toContain(cardId);
}

test("Calendar downloads contacts itself and keeps birthdays live; Home lists today's", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const now = new Date();
  const today = iso(now);
  // Another day in the same month, so the Month view shows both.
  const other = new Date(now);
  other.setDate(now.getDate() <= 20 ? now.getDate() + 1 : now.getDate() - 1);
  const otherDay = iso(other);
  const name = `Aa Birthday ${Date.now().toString(36)}`;
  const age = now.getFullYear() - BIRTH_YEAR;

  const [cardId] = await createContactCards([
    {
      "@type": "Card",
      version: "1.0",
      kind: "individual",
      name: { full: name },
      addressBookIds: { default: true },
      anniversaries: birthday(now),
    },
  ]);
  const context = await signedInContext(browser, await tokenFor(CONTACTS_E2E_USER));
  try {
    // A fresh browser: no Contacts cache, and Contacts is never opened.
    const calendar = await context.newPage();
    const connected = pushConnected(context);
    await calendar.goto(`/calendar/week/${today}`);
    await expect(calendar.locator(".calendar-workspace")).toBeVisible({ timeout: 30_000 });
    await expect(calendar.getByRole("checkbox", { name: "Birthdays" })).toBeChecked();
    // The whole first download runs before the card can show: allow for the dev seed.
    await expect(birthdayCard(calendar, today, cardId!)).toContainText(`${name} (${age})`, {
      timeout: 60_000,
    });
    await connected;

    // Month view, by in-app navigation: the page is never reloaded from here on.
    await calendar.evaluate((next) => {
      history.pushState({}, "", next);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/calendar/month/${today}`);
    await expect(calendar.locator(".calendar-main")).toHaveAttribute("data-view", "month");
    await expect(birthdayCard(calendar, today, cardId!)).toBeVisible();

    // Read-only: a drag leaves it on its day, a click opens the preview.
    const card = birthdayCard(calendar, today, cardId!);
    const box = (await card.boundingBox())!;
    await calendar.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await calendar.mouse.down();
    await calendar.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2 + 10, {
      steps: 8,
    });
    await calendar.mouse.up();
    await expect(birthdayCard(calendar, today, cardId!)).toBeVisible();
    await expect(anyBirthdayCard(calendar, cardId!)).toHaveCount(1);
    await birthdayCard(calendar, today, cardId!).click();
    await expect(calendar.getByRole("button", { name: "Open in Contacts" })).toBeVisible();
    await calendar.keyboard.press("Escape");

    // Home lists the birthday today (its own tab: Home only reads the cache).
    const home = await context.newPage();
    await home.goto("/today");
    await expect(home.getByRole("region", { name: "Birthdays" })).toContainText(name, {
      timeout: 30_000,
    });
    await home.close();

    // Another client moves the birthday: the open Calendar follows without a reload.
    await setBirthday(cardId!, other);
    await expect(birthdayCard(calendar, otherDay, cardId!)).toBeVisible({ timeout: 20_000 });
    await expect(birthdayCard(calendar, today, cardId!)).toHaveCount(0);

    // And clears it: the card goes.
    await setBirthday(cardId!, null);
    await expect(anyBirthdayCard(calendar, cardId!)).toHaveCount(0, { timeout: 20_000 });

    // Home by itself, with no page open: a birthday set today meanwhile is caught up when Home
    // opens (from the stored sync state), then Home follows later changes without a reload.
    await calendar.close();
    await setBirthday(cardId!, now);
    const homeAlone = await context.newPage();
    const homeConnected = pushConnected(context);
    await homeAlone.goto("/today");
    await expect(homeAlone.getByRole("region", { name: "Birthdays" })).toContainText(name, {
      timeout: 30_000,
    });
    await homeConnected;
    await setBirthday(cardId!, null);
    await expect(homeAlone.getByText(name)).toHaveCount(0, { timeout: 20_000 });
  } finally {
    await context.close();
    await destroyContactCards(cardId ? [cardId] : []);
  }
});
