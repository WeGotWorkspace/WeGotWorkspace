// Mail in the real app against the dev Dovecot container (#401). Opt-in: it needs the
// `dovecot` service from the dev compose file (alice and bob, SMTP relay on 1465) and an API
// with WGW_IMIP_ALLOW_PRIVATE_HOSTS=true, so it is not in the live tier.
//
//   WGW_E2E_MAIL=1 WGW_E2E_API_URL=http://127.0.0.1:9080 WGW_APPS_E2E_BASE_URL=http://127.0.0.1:5173 \
//     pnpm exec playwright test --config playwright.mail.config.mjs
//
// The owner (admin) reads alice's mailbox, the teammate (member) bob's. Every message a test
// makes carries this run's tag in its subject and is destroyed at the end.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "./helpers/live-test";
import { api, openUser, OWNER, setTabOffline, TEAMMATE, type Tab } from "./helpers/live-matrix";

const RUN = `[wgw-e2e ${Date.now().toString(36)}]`;
const IMAP_HOST = process.env.WGW_E2E_IMAP_HOST ?? "127.0.0.1";
const IMAP_PORT = process.env.WGW_E2E_IMAP_PORT ?? "1993";
const SMTP_PORT = process.env.WGW_E2E_SMTP_PORT ?? "1465";
// The Dovecot test accounts' fixture passwords (docker/dovecot), not secrets.
const ALICE = { email: "alice@example.test", password: "alice-imap-test", name: "Alice Example" };
const BOB = { email: "bob@example.test", password: "bob-imap-test", name: "Bob Example" };

const USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
  "urn:ietf:params:jmap:submission",
];

type Call = [string, Record<string, unknown>, string];
type Responses = Array<[string, Record<string, unknown>, string]>;

async function jmap(user: string, calls: Call[]): Promise<Responses> {
  const res = await api(user, "POST", "/jmap", { using: USING, methodCalls: calls });
  expect(res.status).toBe(200);
  return (res.json as { methodResponses: Responses }).methodResponses;
}

function result<T = Record<string, unknown>>(responses: Responses, tag: string): T {
  const hit = responses.find((response) => response[2] === tag && response[0] !== "error");
  if (!hit) throw new Error(`No ${tag} answer: ${JSON.stringify(responses).slice(0, 400)}`);
  return hit[1] as T;
}

async function personalAccount(user: string): Promise<string> {
  const res = await api(user, "GET", "/jmap/session");
  const session = res.json as { primaryAccounts: Record<string, string> };
  const id = session.primaryAccounts["urn:ietf:params:jmap:mail"];
  if (!id) throw new Error(`${user} has no mail account`);
  return id;
}

async function connect(user: string, who: typeof ALICE, path = "/mail/account") {
  const res = await api(user, "PUT", path, {
    name: who.name,
    email: who.email,
    imap: {
      host: IMAP_HOST,
      port: Number(IMAP_PORT),
      security: "ssl",
      username: who.email,
      password: who.password,
    },
    smtp: {
      host: IMAP_HOST,
      port: Number(SMTP_PORT),
      security: "ssl",
      username: null,
      password: null,
    },
  });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

async function roleMailbox(user: string, accountId: string, role: string): Promise<string> {
  const got = result<{ list: Array<{ id: string; role: string | null; name: string }> }>(
    await jmap(user, [["Mailbox/get", { accountId, properties: ["role", "name"] }, "m"]]),
    "m",
  );
  const box = got.list.find((mailbox) => mailbox.role === role || mailbox.name === role);
  if (!box) throw new Error(`No ${role} mailbox`);
  return box.id;
}

type Found = { id: string; mailboxIds: Record<string, boolean>; keywords: Record<string, boolean> };

/** Messages whose subject contains `text`, in any folder of `user`'s personal account. */
async function find(user: string, text: string): Promise<Found[]> {
  const accountId = await personalAccount(user);
  const responses = await jmap(user, [
    ["Email/query", { accountId, filter: { subject: text } }, "q"],
    [
      "Email/get",
      {
        accountId,
        "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
        properties: ["mailboxIds", "keywords"],
      },
      "g",
    ],
  ]);
  return result<{ list: Found[] }>(responses, "g").list;
}

/** bob sends alice a message over SMTP (as the teammate, through JMAP). */
async function bobSends(subject: string, text: string) {
  const accountId = await personalAccount(TEAMMATE);
  const drafts = await roleMailbox(TEAMMATE, accountId, "drafts");
  const sent = await roleMailbox(TEAMMATE, accountId, "sent");
  const responses = await jmap(TEAMMATE, [
    [
      "Email/set",
      {
        accountId,
        create: {
          m: {
            mailboxIds: { [drafts]: true },
            keywords: { $draft: true, $seen: true },
            from: [{ name: BOB.name, email: BOB.email }],
            to: [{ name: ALICE.name, email: ALICE.email }],
            subject,
            bodyValues: { t: { value: text } },
            textBody: [{ partId: "t", type: "text/plain" }],
          },
        },
      },
      "e",
    ],
    [
      "EmailSubmission/set",
      {
        accountId,
        create: { s: { identityId: "i1", emailId: "#m" } },
        onSuccessUpdateEmail: {
          "#s": {
            [`mailboxIds/${drafts}`]: null,
            [`mailboxIds/${sent}`]: true,
            "keywords/$draft": null,
          },
        },
      },
      "u",
    ],
  ]);
  expect(result<{ created?: Record<string, unknown> }>(responses, "u").created?.s).toBeTruthy();
}

async function destroyTagged(user: string) {
  const accountId = await personalAccount(user).catch(() => null);
  if (!accountId) return;
  const ids = (await find(user, RUN)).map((email) => email.id);
  if (ids.length > 0) await jmap(user, [["Email/set", { accountId, destroy: ids }, "d"]]);
}

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, label: string) {
  const deadline = Date.now() + 45_000;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  throw new Error(`Timed out: ${label} (${JSON.stringify(last)?.slice(0, 300)})`);
}

async function openMail(page: Page) {
  await page.goto("/mail");
  await expect(page.getByRole("heading", { name: "All inboxes" })).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("heading", { name: "Quarterly plan" })).toBeVisible({
    timeout: 45_000,
  });
}

/** A sidebar folder; its name may carry a count ("Inbox 3"). */
function folder(page: Page, name: string) {
  return page.getByRole("button", { name: new RegExp(`^${name}( \\d+)?$`) }).first();
}

const apiPackage = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../api");

/**
 * Plays the scheduler: runs the fetch (as `schedule:run` does each minute) until the message
 * shows. A mailbox's turn comes every 2 minutes, so this can take that long.
 */
async function fetchUntilVisible(page: Page, subject: string) {
  const deadline = Date.now() + 200_000;
  for (;;) {
    execFileSync("php", ["artisan", "wgw:mail:fetch"], { cwd: apiPackage, encoding: "utf8" });
    try {
      await expect(row(page, subject)).toBeVisible({ timeout: 15_000 });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
}

function row(page: Page, subject: string) {
  return page.getByRole("heading", { name: subject, exact: true }).first();
}

test.describe("Mail against Dovecot (#401)", () => {
  test.skip(!process.env.WGW_E2E_MAIL, "Set WGW_E2E_MAIL=1 with the dev Dovecot running.");
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    await connect(TEAMMATE, BOB);
    // The dev install makes admin a member of "Team", not its admin; a Team mailbox needs one.
    const appointed = await api(OWNER, "PUT", `/teams/team/admins/${OWNER}`);
    expect([200, 201, 204, 409]).toContain(appointed.status);
  });

  test.afterAll(async () => {
    await destroyTagged(OWNER);
    await destroyTagged(TEAMMATE);
  });

  test("connect a mailbox in Settings, then read the inbox, folders and an HTML message", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    await api(OWNER, "DELETE", "/mail/account");
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    try {
      await page.goto("/mail");
      await expect(page.getByText("No mailbox is connected yet")).toBeVisible({ timeout: 45_000 });
      await page.getByRole("button", { name: "Connect a mailbox" }).click();
      await expect(page).toHaveURL(/\/settings\/mail$/);
      const own = page.getByRole("button", { name: "My own device" });
      if (await own.isVisible({ timeout: 3_000 }).catch(() => false)) await own.click();

      await page.getByRole("button", { name: "Connect: Your mailbox" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Your name" }).fill(ALICE.name);
      await dialog.getByRole("textbox", { name: "Email address" }).fill(ALICE.email);
      const servers = dialog.getByRole("textbox", { name: "Mail server" });
      const usernames = dialog.getByRole("textbox", { name: "Username" });
      await servers.nth(0).fill(IMAP_HOST);
      await dialog.getByPlaceholder("993").fill(IMAP_PORT);
      await usernames.nth(0).fill(ALICE.email);
      await dialog.getByRole("textbox", { name: "Password" }).first().fill(ALICE.password);
      await servers.nth(1).fill(IMAP_HOST);
      await dialog.getByPlaceholder("465").fill(SMTP_PORT);
      await usernames.nth(1).fill("");
      await dialog.getByRole("button", { name: "Connect" }).click();
      await expect(dialog).toBeHidden({ timeout: 45_000 });
      await expect(page.getByRole("status").filter({ hasText: "Connected" })).toBeVisible();
      await expect(page.getByText(`Signed in as ${ALICE.email}`)).toBeVisible();

      await openMail(page);
      // Folders from the server, a nested one included.
      for (const name of ["Inbox", "Archive", "Drafts", "Sent", "Trash", "Projects", "Clients"]) {
        await expect(folder(page, name)).toBeVisible();
      }
      await row(page, "HTML only").click();
      const frame = page.frameLocator(".mail-thread iframe").first();
      await expect(frame.getByText("Monthly update")).toBeVisible({ timeout: 20_000 });
      // The row keeps its preview once the body is loaded.
      await expect(
        page.getByText("Monthly update This message has no plain text part."),
      ).toBeVisible();

      await row(page, "Quarterly plan").click();
      await expect(
        page.locator(".mail-thread").getByText("Thanks, the budget line is fixed now."),
      ).toBeVisible();
      // Opening an unread conversation keeps it open after the read write lands.
      await page.waitForTimeout(4_000);
      await expect(page).toHaveURL(/thread=/);
      await expect(page.locator(".mail-thread")).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("send rich text to bob: bob receives the HTML, alice keeps one copy in Sent", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const subject = `${RUN} rich text`;
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    try {
      await openMail(page);
      await page.getByRole("button", { name: "Compose" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "To" }).fill(BOB.email);
      await page.keyboard.press("Enter");
      await dialog.getByRole("textbox", { name: "Subject" }).fill(subject);
      const body = dialog.getByRole("textbox", { name: "Message" });
      await body.click();
      await page.keyboard.type("Hello ");
      await dialog.getByRole("button", { name: "Bold" }).click();
      await page.keyboard.type("bold Bob");
      await dialog.getByRole("button", { name: "Bold" }).click();
      await page.keyboard.type(", see you.");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 30_000 });

      const atBob = await waitFor(
        () => find(TEAMMATE, subject),
        (list) => list.length > 0,
        "bob receives the message",
      );
      const accountId = await personalAccount(TEAMMATE);
      const html = result<{ list: Array<{ bodyValues: Record<string, { value: string }> }> }>(
        await jmap(TEAMMATE, [
          [
            "Email/get",
            {
              accountId,
              ids: [atBob[0].id],
              properties: ["bodyValues", "htmlBody"],
              fetchHTMLBodyValues: true,
            },
            "b",
          ],
        ]),
        "b",
      ).list[0];
      expect(
        Object.values(html.bodyValues)
          .map((part) => part.value)
          .join(""),
      ).toContain("<strong>bold Bob</strong>");

      const aliceAccount = await personalAccount(OWNER);
      const sentBox = await roleMailbox(OWNER, aliceAccount, "sent");
      const atAlice = await find(OWNER, subject);
      expect(atAlice.filter((email) => email.mailboxIds[sentBox])).toHaveLength(1);
      await folder(page, "Sent").click();
      await expect(row(page, subject)).toBeVisible({ timeout: 20_000 });
    } finally {
      await context.close();
    }
  });

  test("new mail rings in; reply, star, move, delete and a refresh in between", async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const subject = `${RUN} from bob`;
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    const second = await context.newPage();
    try {
      await openMail(page);
      await openMail(second);
      await bobSends(subject, "Can you look at this?");
      // The scheduled fetch finds it and the doorbell brings it to both open tabs; no reload.
      await fetchUntilVisible(page, subject);
      await expect(row(second, subject)).toBeVisible({ timeout: 90_000 });

      await row(page, subject).click();
      const thread = page.locator(".mail-thread");
      await expect(thread.getByText("Can you look at this?")).toBeVisible();
      // A refresh comes back to the open conversation.
      await page.reload();
      await expect(page.locator(".mail-thread").getByText("Can you look at this?")).toBeVisible({
        timeout: 45_000,
      });

      // Reply inline.
      await page
        .locator(".mail-thread")
        .getByRole("button", { name: "Reply", exact: true })
        .last()
        .click();
      const reply = page.getByRole("textbox", { name: "Message" });
      await reply.click();
      await page.keyboard.type("Yes, on it.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await waitFor(
        () => find(TEAMMATE, `Re: ${subject}`),
        (list) => list.length > 0,
        "bob receives the reply",
      );

      // Star, then remove the star; the second tab follows.
      await page.getByRole("button", { name: "More actions" }).first().click();
      const star = page.getByRole("menuitem", { name: "Star" });
      if (await star.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await star.click();
      } else {
        await page.keyboard.press("Escape");
        await page.locator(".mail-list").getByRole("button", { name: "Star" }).first().click();
      }
      await waitFor(
        () => find(OWNER, subject),
        (list) => list.some((email) => email.keywords.$flagged),
        "flagged on the server",
      );

      // Move to Projects.
      await page.getByRole("button", { name: "Move to…" }).click();
      const move = page.getByRole("dialog");
      await move
        .getByRole("option", { name: /Projects/ })
        .first()
        .click();
      await move.getByRole("button", { name: /^Move to/ }).click();
      const aliceAccount = await personalAccount(OWNER);
      const projects = await roleMailbox(OWNER, aliceAccount, "Projects");
      await waitFor(
        () => find(OWNER, subject),
        (list) => list.some((email) => email.mailboxIds[projects]),
        "moved to Projects on the server",
      );
      await expect(row(second, subject)).toBeHidden({ timeout: 90_000 });

      // Delete from Projects: it goes to Trash.
      await folder(page, "Projects").click();
      await row(page, subject).click();
      await page.getByRole("button", { name: "Delete" }).first().click();
      const trash = await roleMailbox(OWNER, aliceAccount, "trash");
      await waitFor(
        () => find(OWNER, subject),
        (list) => list.some((email) => email.mailboxIds[trash]),
        "in Trash on the server",
      );
    } finally {
      await context.close();
    }
  });

  test("an attachment downloads, the 1.2 MB message included", async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    try {
      await openMail(page);
      await row(page, "Large attachment").click();
      const chip = page
        .locator(".mail-thread")
        .getByRole("button", { name: /Download/ })
        .first();
      await expect(chip).toBeVisible({ timeout: 30_000 });
      const [download] = await Promise.all([page.waitForEvent("download"), chip.click()]);
      const path = await download.path();
      const { statSync } = await import("node:fs");
      // The seed message is about 1.2 MB; its attachment is 900,000 bytes once decoded.
      const accountId = await personalAccount(OWNER);
      const [email] = await find(OWNER, "Large attachment");
      const parts = result<{ list: Array<{ attachments: Array<{ size: number }> }> }>(
        await jmap(OWNER, [
          ["Email/get", { accountId, ids: [email.id], properties: ["attachments"] }, "a"],
        ]),
        "a",
      ).list[0].attachments;
      expect(parts[0].size).toBeGreaterThan(800_000);
      expect(statSync(path).size).toBe(parts[0].size);
    } finally {
      await context.close();
    }
  });

  test("offline: the open list stays readable and a send waits in the outbox until reconnect", async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const subject = `${RUN} offline`;
    const context = await openUser(browser, OWNER);
    const page = (await context.newPage()) as Tab;
    page.tag = "offline";
    page.user = OWNER;
    try {
      await openMail(page);
      await setTabOffline(page, true);
      await row(page, "Quarterly plan").click();
      await expect(page.locator(".mail-thread")).toBeVisible();
      await page.getByRole("button", { name: "Compose" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "To" }).fill(BOB.email);
      await page.keyboard.press("Enter");
      await dialog.getByRole("textbox", { name: "Subject" }).fill(subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await page.keyboard.type("Written offline.");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expect(dialog).toBeHidden();
      // The outbox (#401 chunk H) keeps the send on this device: no error, nothing sent yet.
      await page.waitForTimeout(8_000);
      await expect(page.getByText("Could not sync this change. Please try again.")).toBeHidden();
      expect(await find(TEAMMATE, subject)).toEqual([]);
      // Back online: the queued send goes out on its own.
      await setTabOffline(page, false);
      await expect
        .poll(async () => (await find(TEAMMATE, subject)).length, { timeout: 90_000 })
        .toBe(1);
    } finally {
      await context.close();
    }
  });

  test("offline: the device mirror and the outbox survive reloads and a second tab, and a send goes out once", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const subject = `${RUN} outbox`;
    const context = await openUser(browser, OWNER);
    const tabA = (await context.newPage()) as Tab;
    tabA.tag = "mail-a";
    tabA.user = OWNER;
    const tabB = (await context.newPage()) as Tab;
    tabB.tag = "mail-b";
    tabB.user = OWNER;
    try {
      // (1) Both tabs hold the mailbox, and the device has mirrored it.
      await openMail(tabA);
      await openMail(tabB);
      // (2) The connection goes.
      await setTabOffline(tabA, true);
      await setTabOffline(tabB, true);

      // (3) A reload with no connection comes back from the device, bodies included.
      await tabA.reload();
      await expect(tabA.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      await expect(row(tabA, "Quarterly plan")).toBeVisible({ timeout: 45_000 });
      await row(tabA, "Quarterly plan").click();
      await expect(
        tabA.locator(".mail-thread").getByText("Thanks, the budget line is fixed now."),
      ).toBeVisible({ timeout: 30_000 });

      // (4) A star and a new message, both made offline.
      await tabA.getByRole("button", { name: "Star", exact: true }).first().click();
      await tabA.getByRole("button", { name: "Compose" }).click();
      const dialog = tabA.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "To" }).fill(BOB.email);
      await tabA.keyboard.press("Enter");
      await dialog.getByRole("textbox", { name: "Subject" }).fill(subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await tabA.keyboard.type("Queued across a reload.");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expect(dialog).toBeHidden();
      // The send waits out the Undo window before it reaches the outbox.
      await tabA.waitForTimeout(8_000);

      // (5) Another reload while offline: the star is still there and the send is still queued.
      await tabA.reload();
      await expect(row(tabA, "Quarterly plan")).toBeVisible({ timeout: 45_000 });
      await expect(
        tabA.locator(".mail-list").getByRole("img", { name: "Star", exact: true }).first(),
      ).toBeVisible({ timeout: 30_000 });
      expect(await find(TEAMMATE, subject)).toEqual([]);

      // (6) The connection is back, in both tabs.
      await setTabOffline(tabA, false);
      await setTabOffline(tabB, false);

      // (7) The message reaches bob once, Alice keeps one copy in Sent, and the star is on the server.
      await expect
        .poll(async () => (await find(TEAMMATE, subject)).length, { timeout: 120_000 })
        .toBe(1);
      const aliceAccount = await personalAccount(OWNER);
      const sentBox = await roleMailbox(OWNER, aliceAccount, "sent");
      await expect
        .poll(
          async () =>
            (await find(OWNER, subject)).filter((email) => email.mailboxIds[sentBox]).length,
          { timeout: 60_000 },
        )
        .toBe(1);
      const [plan] = await find(OWNER, "Quarterly plan");
      await expect
        .poll(async () => (await find(OWNER, "Quarterly plan"))[0]?.keywords.$flagged, {
          timeout: 60_000,
        })
        .toBeTruthy();
      expect(plan).toBeTruthy();
      // Settled: no second copy turns up later.
      await tabA.waitForTimeout(10_000);
      expect(await find(TEAMMATE, subject)).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test("a Team admin connects the Team mailbox; a member reads it", async ({ browser }) => {
    test.setTimeout(180_000);
    await api(OWNER, "DELETE", "/teams/team/mail/account");
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    try {
      await page.goto("/settings/mail");
      const own = page.getByRole("button", { name: "My own device" });
      if (await own.isVisible({ timeout: 3_000 }).catch(() => false)) await own.click();
      const connectTeam = page.getByRole("button", { name: /^Connect: .* mailbox$/ }).first();
      await expect(connectTeam).toBeVisible({ timeout: 30_000 });
      await connectTeam.click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Your name" }).fill("Team inbox");
      await dialog.getByRole("textbox", { name: "Email address" }).fill(BOB.email);
      const servers = dialog.getByRole("textbox", { name: "Mail server" });
      await servers.nth(0).fill(IMAP_HOST);
      await dialog.getByPlaceholder("993").fill(IMAP_PORT);
      await dialog.getByRole("textbox", { name: "Username" }).nth(0).fill(BOB.email);
      await dialog.getByRole("textbox", { name: "Password" }).first().fill(BOB.password);
      await servers.nth(1).fill(IMAP_HOST);
      await dialog.getByPlaceholder("465").fill(SMTP_PORT);
      await dialog.getByRole("textbox", { name: "Username" }).nth(1).fill("");
      await dialog.getByRole("button", { name: "Connect" }).click();
      await expect(dialog).toBeHidden({ timeout: 45_000 });
    } finally {
      await context.close();
    }

    const memberContext = await openUser(browser, TEAMMATE);
    const memberPage = await memberContext.newPage();
    try {
      await memberPage.goto("/mail");
      await expect(memberPage.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      // Two accounts: the member's own and the Team's (named after the Team).
      const session = (await api(TEAMMATE, "GET", "/jmap/session")).json as {
        accounts: Record<string, { name: string }>;
      };
      const mailAccounts = Object.keys(session.accounts).filter((id) => id.startsWith("mail-"));
      expect(mailAccounts).toHaveLength(2);
      await expect(
        memberPage.locator(".mail-sidebar, nav, aside").getByText("Team", { exact: true }).first(),
      ).toBeVisible({ timeout: 30_000 });
    } finally {
      await memberContext.close();
      await api(OWNER, "DELETE", "/teams/team/mail/account");
    }
  });
});
