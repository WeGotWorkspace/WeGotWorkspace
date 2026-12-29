import { DEFAULT_PUSH_TIMING } from "../src/lib/jmap-client/push/event-source-transport";
import { DEFAULT_GOVERNOR_OPTIONS } from "../src/lib/traffic/request-governor";
import { expect, test, type BrowserContext, type Page, type Request } from "./helpers/live-test";
import { openUser, OWNER, TEAMMATE } from "./helpers/live-matrix";

/**
 * Chat writes over JMAP: two people in their own browsers write in their DM
 * from the composer, edit, react and delete, and each sees the other's change
 * on push without a reload. Room signaling is blocked, so no mesh carries it. Every write is a `ChatMessage/set` or
 * `ChatChannel/set` on `/jmap`; no browser sends a REST chat write.
 *
 * The bound per change is the one of meet-chat-push.spec.ts: one push
 * interval of a quiet visible tab plus three paced background requests.
 */

const BACKGROUND_SLOT_MS = 60_000 / DEFAULT_GOVERNOR_OPTIONS.backgroundPerMinute;
const PUSH_BOUND_MS = DEFAULT_PUSH_TIMING.idleRetryMs + 3 * BACKGROUND_SLOT_MS + 1_000;
/** A delete waits out its Undo window (`DELETE_UNDO_MS` in use-meet-message-delete.ts) first. */
const DELETE_UNDO_MS = 10_000;

test.use({ storageState: { cookies: [], origins: [] }, actionTimeout: 15_000 });

test("two people write in their DM over JMAP and see each other's changes on push", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const run = `jmapw${Date.now().toString(36)}`;
  let owner: BrowserContext | null = null;
  let mate: BrowserContext | null = null;
  try {
    owner = await openUser(browser, OWNER);
    mate = await openUser(browser, TEAMMATE);
    // No mesh between the two browsers: room signaling never answers, so a change can
    // only arrive through push and the JMAP pull it starts.
    await owner.route("**/api/v1/rooms/p_*/**", (route) => route.abort());
    await mate.route("**/api/v1/rooms/p_*/**", (route) => route.abort());
    const ownerWrites = watchWrites(owner);
    const mateWrites = watchWrites(mate);
    const ownerPush = pushConnected(owner);
    const matePush = pushConnected(mate);
    const tabA = await openDm(owner, TEAMMATE);
    const tabB = await openDm(mate, OWNER);
    await Promise.all([ownerPush, matePush]);

    // A → B
    const first = `${run} from the owner`;
    await send(tabA, first);
    await expect(message(tabA, first)).toBeVisible();
    await expect(message(tabB, first)).toBeVisible({ timeout: PUSH_BOUND_MS });

    // B → A
    const reply = `${run} reply from the teammate`;
    await send(tabB, reply);
    await expect(message(tabA, reply)).toBeVisible({ timeout: PUSH_BOUND_MS });

    // A edits; B sees the new text.
    const edited = `${run} edited by the owner`;
    await editLast(tabA, first, edited);
    await expect(message(tabB, edited)).toBeVisible({ timeout: PUSH_BOUND_MS });

    // B reacts to the edited message; A sees the reaction.
    await react(tabB, edited);
    await expect(reactionOn(tabA, edited)).toBeVisible({ timeout: PUSH_BOUND_MS });

    // A deletes it; once the Undo window is over it leaves B's thread.
    await deleteMessage(tabA, edited);
    await expect(message(tabB, edited)).toHaveCount(0, { timeout: DELETE_UNDO_MS + PUSH_BOUND_MS });

    expect(ownerWrites.rest, "REST chat writes from the owner's browser").toEqual([]);
    expect(mateWrites.rest, "REST chat writes from the teammate's browser").toEqual([]);
    expect(ownerWrites.jmap).toEqual(expect.arrayContaining(["ChatMessage/set"]));
    expect(mateWrites.jmap).toEqual(expect.arrayContaining(["ChatMessage/set"]));
    // Reading the DM moves the read marker over JMAP too.
    expect([...ownerWrites.jmap, ...mateWrites.jmap]).toContain("ChatChannel/set");
  } finally {
    await owner?.close();
    await mate?.close();
  }
});

async function openDm(context: BrowserContext, peer: string): Promise<Page> {
  const tab = await context.newPage();
  await tab.goto(`/meet/dms/${peer}`);
  await expect(composer(tab)).toBeVisible({ timeout: 60_000 });
  return tab;
}

function composer(tab: Page) {
  return tab.getByRole("textbox", { name: /message/i }).last();
}

function message(tab: Page, body: string) {
  return tab.getByText(body, { exact: true }).first();
}

/** The message row showing `body`, with its hover actions. */
async function messageRow(tab: Page, body: string) {
  const row = tab.locator("article.chat-message").filter({ hasText: body }).first();
  await row.hover();
  return row;
}

async function send(tab: Page, body: string): Promise<void> {
  await composer(tab).fill(body);
  await composer(tab).press("Enter");
}

/** Message actions → Edit, new text, Enter to save. */
async function editLast(tab: Page, body: string, next: string): Promise<void> {
  const row = await messageRow(tab, body);
  await row.getByRole("button", { name: "Edit", exact: true }).click();
  const box = tab.locator("article.chat-message[data-editing='true']").getByRole("textbox");
  await box.fill(next);
  await box.press("Enter");
  await expect(message(tab, next)).toBeVisible();
}

/** Message actions → Add reaction → 👍. */
async function react(tab: Page, body: string): Promise<void> {
  const row = await messageRow(tab, body);
  await row.getByRole("button", { name: "Add reaction", exact: true }).click();
  await tab.getByRole("button", { name: "👍", exact: true }).click();
}

function reactionOn(tab: Page, body: string) {
  return tab
    .locator("article.chat-message")
    .filter({ hasText: body })
    .first()
    .getByRole("button", { name: /👍/ })
    .first();
}

/** Message actions → Delete. */
async function deleteMessage(tab: Page, body: string): Promise<void> {
  const row = await messageRow(tab, body);
  await row.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(message(tab, body)).toHaveCount(0);
}

/** Chat writes this context sends: REST ones (none expected) and JMAP `/set` method names. */
function watchWrites(context: BrowserContext): { rest: string[]; jmap: string[] } {
  const seen = { rest: [] as string[], jmap: [] as string[] };
  context.on("request", (request: Request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/api/v1/jmap")) {
      const calls = (request.postDataJSON() as { methodCalls?: unknown[][] } | null)?.methodCalls;
      for (const call of calls ?? []) {
        const method = String(call[0]);
        if (/^Chat(Message|Channel)\/set$/.test(method)) seen.jmap.push(method);
      }
      return;
    }
    // `file-access` is a read sent as POST; every other non-GET under /chat is a write.
    if (
      url.pathname.includes("/api/v1/chat/") &&
      request.method() !== "GET" &&
      !url.pathname.endsWith("/file-access")
    ) {
      seen.rest.push(`${request.method()} ${url.pathname}`);
    }
  });
  return seen;
}

function pushConnected(context: BrowserContext): Promise<unknown> {
  return context.waitForEvent("response", {
    predicate: (response) => /\/jmap\/events\//.test(response.url()) && response.status() === 200,
    timeout: 30_000,
  });
}
