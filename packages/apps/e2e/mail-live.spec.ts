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
import { expect, type Locator, test, type Page } from "./helpers/live-test";
import {
  api,
  apiToken,
  openUser,
  OWNER,
  setTabOffline,
  TEAMMATE,
  type Tab,
} from "./helpers/live-matrix";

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
  "urn:wgw:jmap:mail-signatures",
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

/** bob sends alice a message over SMTP (as the teammate, through JMAP); `html` adds that part. */
async function bobSends(subject: string, text: string, html?: string) {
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
            bodyValues: { t: { value: text }, ...(html ? { h: { value: html } } : {}) },
            textBody: [{ partId: "t", type: "text/plain" }],
            ...(html ? { htmlBody: [{ partId: "h", type: "text/html" }] } : {}),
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

/** A 4×4 red PNG: a message's own image, shown by `cid:`. */
const INLINE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGP4z8AARwzEcQCukw/x0F8jngAAAABJRU5ErkJggg==",
  "base64",
);

/** bob sends alice an HTML message whose image is a part of it (`multipart/related`). */
async function bobSendsInlineImage(subject: string) {
  const accountId = await personalAccount(TEAMMATE);
  const base = process.env.WGW_E2E_API_URL ?? "http://127.0.0.1:9080";
  const upload = await fetch(`${base}/api/v1/jmap/upload/${accountId}`, {
    method: "POST",
    headers: { "Content-Type": "image/png", Authorization: `Bearer ${await apiToken(TEAMMATE)}` },
    body: INLINE_PNG,
  });
  expect(upload.status).toBe(201);
  const { blobId } = (await upload.json()) as { blobId: string };
  const drafts = await roleMailbox(TEAMMATE, accountId, "drafts");
  const sent = await roleMailbox(TEAMMATE, accountId, "sent");
  const html = '<p>Our logo:</p><img id="wgw-inline" src="cid:logo.1@example.test" alt="logo">';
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
            bodyValues: { h: { value: html } },
            htmlBody: [{ partId: "h", type: "text/html" }],
            attachments: [
              { blobId, type: "image/png", disposition: "inline", cid: "logo.1@example.test" },
            ],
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

async function waitFor<T>(
  read: () => Promise<T>,
  ok: (value: T) => boolean,
  label: string,
  timeout = 45_000,
) {
  const deadline = Date.now() + timeout;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  throw new Error(`Timed out: ${label} (${JSON.stringify(last)?.slice(0, 300)})`);
}

/** With WGW_E2E_DUMP_DIR: the device's outbox rows and what the page logged, at a failure. */
async function dumpOutbox(page: Page, log: string[], subject: string) {
  const dir = process.env.WGW_E2E_DUMP_DIR;
  if (!dir) return;
  const outbox = await page
    .evaluate(async () => {
      const out: Record<string, unknown> = { online: navigator.onLine };
      for (const info of await indexedDB.databases()) {
        if (!info.name) continue;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const open = indexedDB.open(info.name as string);
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const stores = [...db.objectStoreNames].filter((name) => /outbox|meta/i.test(name));
        for (const store of stores) {
          out[`${info.name}/${store}`] = await new Promise((resolve) => {
            const all = db.transaction(store).objectStore(store).getAll();
            all.onsuccess = () => resolve(all.result);
            all.onerror = () => resolve(String(all.error));
          });
        }
        db.close();
      }
      return out;
    })
    .catch((error) => ({ error: String(error) }));
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(dir, { recursive: true });
  const file = `${dir}/offline-${Date.now()}.json`;
  writeFileSync(file, JSON.stringify({ subject, at: Date.now(), outbox, log }, null, 2));
}

/** Whether a message body containing `needle` is in the device's Mail mirror (`mail_bodies`). */
async function bodyOnDevice(page: Page, needle: string): Promise<boolean> {
  return page.evaluate(async (text) => {
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(info.name as string);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      try {
        if (![...db.objectStoreNames].includes("mail_bodies")) continue;
        const rows = await new Promise<unknown[]>((resolve) => {
          const all = db.transaction("mail_bodies").objectStore("mail_bodies").getAll();
          all.onsuccess = () => resolve(all.result);
          all.onerror = () => resolve([]);
        });
        if (rows.some((row) => JSON.stringify(row).includes(text))) return true;
      } finally {
        db.close();
      }
    }
    return false;
  }, needle);
}

/** Removes a file this run saved in Drive (by path), so runs do not pile up copies. */
async function destroyDriveFile(user: string, path: string) {
  const located = await api(user, "GET", `/files/node?path=${encodeURIComponent(path)}`);
  if (located.status !== 200) return;
  const id = (located.json as { data: { id: string } }).data.id;
  const session = (await api(user, "GET", "/jmap/session")).json as {
    primaryAccounts: Record<string, string>;
  };
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:filenode"];
  if (!accountId) return;
  await api(user, "POST", "/jmap", {
    using: ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:filenode"],
    methodCalls: [["FileNode/set", { accountId, destroy: [id] }, "d"]],
  });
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

/**
 * The subject, checked. Filled within milliseconds of adding a recipient it was sometimes lost;
 * the send then stopped at "Send without a subject?" and the test missed it.
 */
async function fillSubject(dialog: Locator, subject: string) {
  const box = dialog.getByRole("textbox", { name: "Subject" });
  await box.fill(subject);
  await expect(box).toHaveValue(subject);
}

/**
 * The composer really closed. `getByRole("dialog")` alone is not enough: a confirm on top of it
 * hides the composer from the accessibility tree.
 */
async function expectComposerClosed(page: Page) {
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^(New message|Reply|Forward)/ })).toHaveCount(0, {
    timeout: 30_000,
  });
}

/**
 * Reply, Reply all or Forward under the open conversation: the compose window. The prefilled
 * subject is checked as soon as it opens, the moment a subject was sometimes lost.
 */
async function openAnswer(page: Page, name: "Reply" | "Reply all" | "Forward") {
  await page.locator(".mail-thread").getByRole("button", { name, exact: true }).last().click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: name === "Forward" ? "Forward" : "Reply" }),
  ).toBeVisible();
  return dialog;
}

/** One recipient, typed at machine speed: type, Enter once, and see the chip. */
async function addRecipient(page: Page, email: string) {
  const dialog = page.getByRole("dialog");
  const to = dialog.getByRole("combobox", { name: "To" });
  await expect(to).toBeEditable({ timeout: 15_000 });
  await to.fill(email);
  await expect(to).toHaveValue(email);
  await to.press("Enter");
  await expect(dialog.getByRole("button", { name: /^Remove / })).toHaveCount(1);
  await expect(to).toHaveValue("");
}

/**
 * Holds the page's animation frames, as a busy main thread does (a large mailbox loading), and
 * releases them on demand. Install before the page loads.
 */
async function holdableAnimationFrames(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __wgwHoldFrames: boolean;
      __wgwReleaseFrames: () => void;
    };
    const native = window.requestAnimationFrame.bind(window);
    const queued: FrameRequestCallback[] = [];
    w.__wgwHoldFrames = false;
    w.__wgwReleaseFrames = () => {
      w.__wgwHoldFrames = false;
      for (const callback of queued.splice(0)) native(callback);
    };
    window.requestAnimationFrame = (callback) => {
      if (!w.__wgwHoldFrames) return native(callback);
      queued.push(callback);
      return 0;
    };
  });
  return {
    hold: () =>
      page.evaluate(() => {
        (window as unknown as { __wgwHoldFrames: boolean }).__wgwHoldFrames = true;
      }),
    /** Runs what waited, and returns once two frames have been drawn. */
    release: () =>
      page.evaluate(async () => {
        (window as unknown as { __wgwReleaseFrames: () => void }).__wgwReleaseFrames();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }),
  };
}

function row(page: Page, subject: string) {
  return page.getByRole("heading", { name: subject, exact: true }).first();
}

/**
 * The three-step connect dialog (#401): sign in; a test domain publishes no servers, so their
 * names are asked; the usual ports do not answer here, so the last step takes the ports.
 */
async function connectThroughDialog(
  dialog: Locator,
  account: { name: string; email: string; password: string },
): Promise<void> {
  await dialog.getByRole("textbox", { name: "Your name" }).fill(account.name);
  await dialog.getByRole("textbox", { name: "Email address" }).fill(account.email);
  await dialog.getByRole("textbox", { name: "Password" }).first().fill(account.password);
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog.getByRole("heading", { name: "Mail servers" })).toBeVisible({
    timeout: 30_000,
  });
  await dialog.getByRole("textbox", { name: "Incoming mail server" }).fill(IMAP_HOST);
  await dialog.getByRole("textbox", { name: "Outgoing mail server" }).fill(IMAP_HOST);
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog.getByRole("heading", { name: "Server settings" })).toBeVisible({
    timeout: 30_000,
  });
  // Filled in from the steps before.
  await expect(dialog.getByRole("textbox", { name: "Mail server" }).nth(0)).toHaveValue(IMAP_HOST);
  await expect(dialog.getByRole("textbox", { name: "Username" }).nth(0)).toHaveValue(account.email);
  await dialog.getByPlaceholder("993").fill(IMAP_PORT);
  await dialog.getByPlaceholder("465").fill(SMTP_PORT);
  await dialog.getByRole("button", { name: "Connect" }).click();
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
      await connectThroughDialog(dialog, ALICE);
      await expect(dialog).toBeHidden({ timeout: 45_000 });
      await expect(page.getByRole("status").filter({ hasText: "Connected" })).toBeVisible();
      await expect(page.getByText(`Signed in as ${ALICE.email}`)).toBeVisible();
      // The folder of each role, as the server's flags and names say; nothing is changed here.
      await page.getByRole("button", { name: "More options: Your mailbox" }).click();
      await page.getByRole("menuitem", { name: "Folders…" }).click();
      const folders = page.getByRole("dialog", { name: "Folders: Your mailbox" });
      for (const role of ["Sent", "Drafts", "Trash"]) {
        await expect(folders.getByRole("combobox", { name: role })).toContainText(role, {
          timeout: 20_000,
        });
      }
      await folders.getByRole("button", { name: "Done" }).click();
      await expect(folders).toBeHidden();

      await openMail(page);
      // With the app rail docked, Mail's Settings is the sidebar header button.
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      const settings = page.getByRole("dialog");
      await expect(settings.getByText("Your mailbox").first()).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(settings).toBeHidden();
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
    const log: string[] = [];
    page.on("console", (message) => log.push(`${Date.now()} ${message.type()} ${message.text()}`));
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().includes("/jmap")) {
        log.push(`${Date.now()} jmap POST ${(request.postData() ?? "").slice(0, 160)}`);
      }
    });
    try {
      await openMail(page);
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await addRecipient(page, BOB.email);
      await fillSubject(dialog, subject);
      const body = dialog.getByRole("textbox", { name: "Message" });
      await body.click();
      await page.keyboard.type("Hello ");
      await dialog.getByRole("button", { name: "Bold" }).click();
      await page.keyboard.type("bold Bob");
      await dialog.getByRole("button", { name: "Bold" }).click();
      await page.keyboard.type(", see you.");
      log.push(`${Date.now()} test: send clicked`);
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expectComposerClosed(dialog.page());

      const atBob = await waitFor(
        () => find(TEAMMATE, subject),
        (list) => list.length > 0,
        "bob receives the message",
      ).catch(async (error: unknown) => {
        await dumpOutbox(page, log, subject);
        throw error;
      });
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
      // The same copy in the view across every mailbox, once; never under Unread.
      await folder(page, "All sent").click();
      await expect(page.getByRole("heading", { name: "All sent" })).toBeVisible();
      await expect(row(page, subject)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("heading", { name: subject, exact: true })).toHaveCount(1);
      await folder(page, "Unread").click();
      await expect(page.getByRole("heading", { name: "Unread" })).toBeVisible();
      await expect(page.getByRole("heading", { name: subject, exact: true })).toHaveCount(0);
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

      // Reply: the compose window opens prefilled, the cursor in the text.
      const replyDialog = await openAnswer(page, "Reply");
      await expect(replyDialog.getByRole("textbox", { name: "Subject" })).toHaveValue(
        `Re: ${subject}`,
      );
      await expect(replyDialog.getByRole("button", { name: /^Remove Bob/ })).toHaveCount(1);
      await expect(replyDialog.getByRole("textbox", { name: "Message" })).toBeFocused();
      await page.keyboard.type("Yes, on it.");
      await replyDialog.getByRole("button", { name: "Send", exact: true }).click();
      await expectComposerClosed(page);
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

  test("an image a message shows by cid: loads, with remote images off; it is not a file", async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const subject = `${RUN} inline image`;
    await bobSendsInlineImage(subject);
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    try {
      await openMail(page);
      await fetchUntilVisible(page, subject);
      await row(page, subject).click();
      const image = page.frameLocator(".mail-thread iframe").first().locator("#wgw-inline");
      await expect(image).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), {
          timeout: 20_000,
        })
        .toBe(4);
      expect(await image.getAttribute("src")).toMatch(/^blob:/);
      // Its own image, not remote content: no notice, and not listed as a file to download.
      await expect(
        page.getByText("Images from the web are hidden to protect your privacy."),
      ).toHaveCount(0);
      await expect(
        page.locator(".mail-thread").getByRole("button", { name: /Download/ }),
      ).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test("an image that failed to load offline loads once the tab is back online", async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const subject = `${RUN} inline image offline`;
    await bobSendsInlineImage(subject);
    const context = await openUser(browser, OWNER);
    const page = (await context.newPage()) as Tab;
    try {
      await openMail(page);
      await fetchUntilVisible(page, subject);
      const image = page.frameLocator(".mail-thread iframe").first().locator("#wgw-inline");
      // Read once online, so its body is on the device.
      await row(page, subject).click();
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), {
          timeout: 20_000,
        })
        .toBe(4);
      // The background sync writes a new message's body to the device; wait for it there.
      await expect.poll(() => bodyOnDevice(page, "wgw-inline"), { timeout: 60_000 }).toBe(true);
      // The dev server has no service worker: block the API, not the shell, for the reload. It
      // clears the body and image URLs held in memory; the body comes from the device.
      await context.route("**/api/v1/**", (route) => route.abort("failed"));
      await page.reload();
      await expect(row(page, subject)).toBeVisible({ timeout: 45_000 });
      await setTabOffline(page, true);
      // After a reload the conversation may already be open.
      if (!(await image.isVisible())) await row(page, subject).click();
      await expect(image).toBeVisible({ timeout: 20_000 });
      // The part cannot be fetched without the network: still `cid:`, nothing drawn.
      expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(0);
      // Lift the block only to reconnect: while routed the HTTP cache is off, so the image
      // could not come from it while offline.
      await context.unroute("**/api/v1/**");
      await setTabOffline(page, false);
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth), {
          timeout: 45_000,
        })
        .toBe(4);
      expect(await image.getAttribute("src")).toMatch(/^blob:/);
    } finally {
      await context.close();
    }
  });

  test("save as draft from the Send menu and with Cmd/Ctrl+S: the window closes, one draft on the server", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const subject = `${RUN} saved draft`;
    const aliceAccount = await personalAccount(OWNER);
    const drafts = await roleMailbox(OWNER, aliceAccount, "drafts");
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    const preview = async () => {
      const list = await find(OWNER, subject);
      if (list.length !== 1) return { count: list.length, inDrafts: false, preview: "" };
      const got = result<{ list: Array<{ preview: string }> }>(
        await jmap(OWNER, [
          [
            "Email/get",
            { accountId: aliceAccount, ids: [list[0].id], properties: ["preview"] },
            "g",
          ],
        ]),
        "g",
      );
      return {
        count: 1,
        inDrafts: Boolean(list[0].mailboxIds[drafts] && list[0].keywords.$draft),
        preview: got.list[0]?.preview ?? "",
      };
    };
    try {
      await openMail(page);
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await addRecipient(page, BOB.email);
      await fillSubject(dialog, subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      // Saved right after typing: Save as draft does not wait for the autosave.
      await page.keyboard.type("First version.");
      await dialog.getByRole("button", { name: "More send options" }).click();
      await page.getByRole("menuitem", { name: "Save as draft" }).click();
      await expectComposerClosed(page);
      await expect(page.getByText("Saved to Drafts")).toBeVisible();
      await waitFor(
        preview,
        (state) => state.count === 1 && state.inDrafts && /First version/.test(state.preview),
        "the draft is in Drafts on the server",
        60_000,
      );

      // Open it again from Drafts, change it and save with the keyboard.
      await folder(page, "Drafts").click();
      await row(page, subject).click();
      await page.getByRole("button", { name: "Edit draft" }).first().click();
      await expect(dialog.getByRole("textbox", { name: "Subject" })).toHaveValue(subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(" Second version.");
      await page.keyboard.press("ControlOrMeta+s");
      await expectComposerClosed(page);
      // The first save's toast can still show: the newest one is this save's.
      await expect(page.getByText("Saved to Drafts").last()).toBeVisible();
      await waitFor(
        preview,
        (state) => state.count === 1 && state.inDrafts && /Second version/.test(state.preview),
        "the saved draft replaces the first one",
        60_000,
      );
      // Nothing was sent.
      expect(await find(TEAMMATE, subject)).toHaveLength(0);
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

  test("an attachment saves to Drive: the toast names it, the file is in Mail attachments", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    let savedPath: string | null = null;
    try {
      await openMail(page);
      await row(page, "Large attachment").click();
      const more = page
        .locator(".mail-thread")
        .getByRole("button", { name: /^More for / })
        .first();
      await expect(more).toBeVisible({ timeout: 30_000 });
      await more.click();
      await page.getByRole("menuitem", { name: "Save to Drive", exact: true }).click();

      const toast = page.getByText(/^Saved to Drive: /);
      await expect(toast).toBeVisible({ timeout: 30_000 });
      const name = ((await toast.textContent()) ?? "").replace(/^Saved to Drive: /, "").trim();
      expect(name).not.toBe("");
      savedPath = `/users/${OWNER}/Mail attachments/${name}`;
      const located = await api(OWNER, "GET", `/files/node?path=${encodeURIComponent(savedPath)}`);
      expect(located.status, JSON.stringify(located.json)).toBe(200);

      // Open in Drive shows the folder the file landed in, in a new tab.
      const [drive] = await Promise.all([
        context.waitForEvent("page"),
        page.getByRole("button", { name: "Open in Drive" }).click(),
      ]);
      await expect(drive).toHaveURL(/\/drive\?view=folder&path=/, { timeout: 30_000 });
      await expect(drive.getByText(name).first()).toBeVisible({ timeout: 45_000 });
    } finally {
      if (savedPath) await destroyDriveFile(OWNER, savedPath);
      await context.close();
    }
  });

  test("a send whose tab closes inside the Undo window goes out once on the next load", async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const subject = `${RUN} closed during undo`;
    const context = await openUser(browser, OWNER);
    try {
      const page = await context.newPage();
      await openMail(page);
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await addRecipient(page, BOB.email);
      await fillSubject(dialog, subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await page.keyboard.type("Sent, then the tab closed.");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expectComposerClosed(page);
      // Well inside the Undo window: the send has not started yet.
      await page.waitForTimeout(1_500);
      expect(await find(TEAMMATE, subject)).toEqual([]);
      await page.close({ runBeforeUnload: true });

      const again = await context.newPage();
      await openMail(again);
      const atBob = await waitFor(
        () => find(TEAMMATE, subject),
        (list) => list.length > 0,
        "bob receives the message sent before the tab closed",
        60_000,
      );
      expect(atBob).toHaveLength(1);
      const aliceAccount = await personalAccount(OWNER);
      const sentBox = await roleMailbox(OWNER, aliceAccount, "sent");
      await waitFor(
        async () => (await find(OWNER, subject)).filter((email) => email.mailboxIds[sentBox]),
        (list) => list.length === 1,
        "alice keeps one copy in Sent",
      );
      await again.waitForTimeout(5_000);
      expect(await find(TEAMMATE, subject)).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test("a reload 0, 50 or 300 ms after Send, with or without the server, still sends once", async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const aliceAccount = await personalAccount(OWNER);
    const sent = await roleMailbox(OWNER, aliceAccount, "sent");
    for (const withServer of [true, false]) {
      for (const after of [0, 50, 300]) {
        const subject = `${RUN} reload ${after} ${withServer ? "online" : "offline"}`;
        const context = await openUser(browser, OWNER);
        const page = (await context.newPage()) as Tab;
        try {
          await openMail(page);
          if (!withServer) {
            // Without the server from the start, as after a reload with no connection.
            await context.route("**/api/v1/**", (route) => route.abort("failed"));
            await page.reload();
            await expect(page.getByRole("heading", { name: "All inboxes" })).toBeVisible({
              timeout: 45_000,
            });
          }
          await page.getByRole("button", { name: "Compose", exact: true }).click();
          const dialog = page.getByRole("dialog");
          await addRecipient(page, BOB.email);
          await fillSubject(dialog, subject);
          await dialog.getByRole("textbox", { name: "Message" }).click();
          await page.keyboard.type(`Reloaded ${after} ms after Send.`);
          await dialog.getByRole("button", { name: "Send", exact: true }).click();
          if (after > 0) await page.waitForTimeout(after);
          await page.reload();
          await expect(page.getByRole("heading", { name: "All inboxes" })).toBeVisible({
            timeout: 45_000,
          });
          if (!withServer) {
            // The hold ends without the server; then it comes back.
            await page.waitForTimeout(20_000);
            expect(await find(TEAMMATE, subject)).toEqual([]);
            await context.unroute("**/api/v1/**");
            await setTabOffline(page, true);
            await setTabOffline(page, false);
          }
          await waitFor(
            () => find(TEAMMATE, subject),
            (list) => list.length > 0,
            `bob receives the message reloaded ${after} ms after Send`,
            90_000,
          );
          await page.waitForTimeout(5_000);
          expect(await find(TEAMMATE, subject)).toHaveLength(1);
          const mine = await find(OWNER, subject);
          expect(mine.filter((email) => email.mailboxIds[sent])).toHaveLength(1);
        } finally {
          await context.close();
        }
      }
    }
  });

  test("offline: the open list stays readable and a send waits in the outbox until reconnect", async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const subject = `${RUN} offline`;
    const context = await openUser(browser, OWNER);
    const page = (await context.newPage()) as Tab;
    const log: string[] = [];
    page.on("console", (message) => log.push(`${Date.now()} ${message.type()} ${message.text()}`));
    page.on("response", async (response) => {
      if (!response.url().includes("/jmap")) return;
      const at = Date.now();
      if (response.request().method() !== "POST") return void log.push(`${at} jmap GET`);
      const body = (await response.json().catch(() => null)) as {
        methodResponses?: [string, Record<string, unknown>][];
      } | null;
      const answers = (body?.methodResponses ?? []).map(([name, args]) => {
        const keys = [
          "created",
          "notCreated",
          "updated",
          "notUpdated",
          "destroyed",
          "notDestroyed",
        ];
        const shown = keys
          .filter((key) => args?.[key])
          .map((key) => `${key}=${JSON.stringify(args[key])}`);
        return `${name}${shown.length ? `(${shown.join(" ").slice(0, 300)})` : ""}`;
      });
      log.push(`${at} jmap POST ${response.status()} ${answers.join(", ")}`);
    });
    page.on("requestfailed", (request) =>
      log.push(`${Date.now()} failed ${request.url()} ${request.failure()?.errorText}`),
    );
    page.tag = "offline";
    page.user = OWNER;
    try {
      await openMail(page);
      await setTabOffline(page, true);
      await row(page, "Quarterly plan").click();
      await expect(page.locator(".mail-thread")).toBeVisible();
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await addRecipient(page, BOB.email);
      await fillSubject(dialog, subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await page.keyboard.type("Written offline.");
      log.push(`${Date.now()} test: send clicked`);
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expectComposerClosed(dialog.page());
      // The outbox (#401 chunk H) keeps the send on this device: no error, nothing sent yet.
      await page.waitForTimeout(8_000);
      await expect(page.getByText("Could not sync this change. Please try again.")).toBeHidden();
      expect(await find(TEAMMATE, subject)).toEqual([]);
      // Back online: the queued send goes out on its own.
      log.push(`${Date.now()} test: back online`);
      await setTabOffline(page, false);
      try {
        await expect
          .poll(async () => (await find(TEAMMATE, subject)).length, { timeout: 90_000 })
          .toBe(1);
      } catch (error) {
        await dumpOutbox(page, log, subject);
        throw error;
      }
    } finally {
      await context.close();
    }
  });

  test("across reloads and tabs without the server: the list comes from the device; a star and a send go out once", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const subject = `${RUN} outbox`;
    const context = await openUser(browser, OWNER);
    const a = (await context.newPage()) as Tab;
    const b = (await context.newPage()) as Tab;
    a.tag = "outbox-a";
    a.user = OWNER;
    const listRow = (page: Page, name: string) =>
      page
        .getByRole("button")
        .filter({ has: page.getByRole("heading", { name, exact: true }) })
        .first();
    try {
      await openMail(a);
      await openMail(b);
      // Read once online, so its body is on the device.
      await row(a, "Quarterly plan").click();
      await expect(a.locator(".mail-thread")).toContainText("budget");

      // The server cannot be reached (the pages still load): reload from the device.
      await context.route("**/api/v1/**", (route) => route.abort("failed"));
      await a.reload();
      await expect(a.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      await row(a, "Quarterly plan").click();
      await expect(a.locator(".mail-thread")).toContainText("budget");

      // Star it and write a message; both wait on the device.
      await a.getByRole("button", { name: "More actions" }).first().click();
      const star = a.getByRole("menuitem", { name: "Star" });
      if (await star.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await star.click();
      } else {
        await a.keyboard.press("Escape");
        await listRow(a, "Quarterly plan").getByRole("button", { name: "Star" }).click();
      }
      await expect(listRow(a, "Quarterly plan").getByRole("img", { name: "Star" })).toBeVisible();
      await a.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = a.getByRole("dialog");
      await addRecipient(a, BOB.email);
      await fillSubject(dialog, subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await a.keyboard.type("Queued on the device.");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expectComposerClosed(dialog.page());

      // Another reload without the server, at once (the send was noted at Send): the star is
      // still there, nothing went out.
      await a.reload();
      await expect(listRow(a, "Quarterly plan").getByRole("img", { name: "Star" })).toBeVisible({
        timeout: 45_000,
      });
      expect(await find(TEAMMATE, subject)).toEqual([]);

      // Back online in both tabs: the outbox goes out, once.
      await context.unroute("**/api/v1/**");
      for (const tab of [a, b] as Tab[]) {
        await setTabOffline(tab, true);
        await setTabOffline(tab, false);
      }
      await waitFor(
        () => find(TEAMMATE, subject),
        (list) => list.length > 0,
        "bob receives the queued message",
      );
      const aliceAccount = await personalAccount(OWNER);
      const sent = await roleMailbox(OWNER, aliceAccount, "sent");
      await waitFor(
        () => find(OWNER, "Quarterly plan"),
        (list) => list.some((email) => email.keywords.$flagged),
        "the star reaches the server",
      );
      // Give a second flush (the other tab, the retry ladder) time to do harm, then count.
      await a.waitForTimeout(10_000);
      expect(await find(TEAMMATE, subject)).toHaveLength(1);
      const mine = await find(OWNER, subject);
      expect(mine.filter((email) => email.mailboxIds[sent])).toHaveLength(1);
      expect(mine).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test("drafts written without a connection: kept across a reload and a second tab, stored once, kept by Undo", async ({
    browser,
  }) => {
    test.setTimeout(360_000);
    const subject = `${RUN} offline draft`;
    const undone = `${RUN} offline undo`;
    const aliceAccount = await personalAccount(OWNER);
    const drafts = await roleMailbox(OWNER, aliceAccount, "drafts");
    /** The previews of the drafts on the server with `text` in the subject. */
    const draftsOnServer = async (text: string): Promise<string[]> => {
      const responses = await jmap(OWNER, [
        [
          "Email/query",
          { accountId: aliceAccount, filter: { subject: text, inMailbox: drafts } },
          "q",
        ],
        [
          "Email/get",
          {
            accountId: aliceAccount,
            "#ids": { resultOf: "q", name: "Email/query", path: "/ids" },
            properties: ["preview"],
          },
          "g",
        ],
      ]);
      return result<{ list: Array<{ preview: string }> }>(responses, "g").list.map(
        (email) => email.preview,
      );
    };
    const oneDraftWith = (text: string, needle: string, what: string) =>
      waitFor(
        () => draftsOnServer(text),
        (list) => list.length === 1 && list[0].includes(needle),
        what,
        90_000,
      );
    const serverDown = () => context.route("**/api/v1/**", (route) => route.abort("failed"));
    const serverUp = () => context.unroute("**/api/v1/**");
    const context = await openUser(browser, OWNER);
    const a = (await context.newPage()) as Tab;
    const b = (await context.newPage()) as Tab;
    const composer = a.getByRole("dialog");
    const openDraft = async (page: Page, name: string) => {
      await folder(page, "Drafts").click();
      // A draft that was just saved gets a new id when the list catches up, which can drop
      // the selection right after the click: click again until the draft shows.
      await expect(async () => {
        await row(page, name).click();
        await page.getByRole("button", { name: "Edit draft" }).first().click({ timeout: 3_000 });
      }).toPass({ timeout: 45_000 });
      await page.getByRole("dialog").getByRole("textbox", { name: "Message" }).click();
      await page.keyboard.press("ControlOrMeta+End");
    };
    try {
      await openMail(a);
      await openMail(b);

      // (a) Offline: write a new message and close it; it stays on this device.
      await setTabOffline(a, true);
      await a.getByRole("button", { name: "Compose", exact: true }).click();
      await addRecipient(a, BOB.email);
      await fillSubject(composer, subject);
      await composer.getByRole("textbox", { name: "Message" }).click();
      await a.keyboard.type("Written offline.");
      await a.keyboard.press("Escape");
      await expectComposerClosed(a);
      await expect(a.getByRole("alert")).toHaveCount(0);
      expect(await draftsOnServer(subject)).toEqual([]);

      // (b) A reload without the server: the draft is in Drafts and opens with its text.
      await serverDown();
      await setTabOffline(a, false);
      await a.reload();
      await expect(a.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      await folder(a, "Drafts").click();
      await row(a, subject).click();
      // An HTML body shows in a sandboxed frame.
      await expect(a.frameLocator(".mail-thread iframe").first().locator("body")).toContainText(
        "Written offline.",
      );

      // (c) Back online: the server holds exactly one draft with that text.
      await serverUp();
      await setTabOffline(a, true);
      await setTabOffline(a, false);
      await oneDraftWith(subject, "Written offline.", "the offline draft reaches the server once");

      // (d) Edited online and closed: still one draft, with the new text.
      await a.reload();
      await openMail(a);
      await openDraft(a, subject);
      await a.keyboard.type(" Edited online.");
      await a.keyboard.press("Escape");
      await expectComposerClosed(a);
      await oneDraftWith(subject, "Edited online.", "the online edit replaces the draft");

      // (e) Tab A writes offline with the composer open; tab B, online, stores that save. Tab A's
      // next save replaces what B stored, and Discard in A leaves nothing behind.
      await openDraft(a, subject);
      await setTabOffline(a, true);
      await a.keyboard.type(" Typed offline in tab A.");
      await expect(composer.getByText("Saved", { exact: false })).toBeVisible({ timeout: 15_000 });
      await setTabOffline(b, true);
      await setTabOffline(b, false);
      await oneDraftWith(subject, "Typed offline in tab A.", "tab B stores tab A's offline save");
      await setTabOffline(a, false);
      await a.keyboard.type(" Back online in tab A.");
      await a.keyboard.press("Escape");
      await expectComposerClosed(a);
      await oneDraftWith(subject, "Back online in tab A.", "tab A replaces the copy tab B stored");
      await a.waitForTimeout(5_000);
      expect(await draftsOnServer(subject)).toHaveLength(1);
      await openDraft(a, subject);
      await composer.getByRole("button", { name: "Discard draft" }).click();
      await a.getByRole("alertdialog").getByRole("button", { name: "Discard draft" }).click();
      await expectComposerClosed(a);
      await waitFor(
        () => draftsOnServer(subject),
        (list) => list.length === 0,
        "Discard leaves no draft",
        60_000,
      );

      // (f) Offline: write, Send, Undo, reload: the draft and its text are still there.
      await setTabOffline(a, true);
      await a.getByRole("button", { name: "Compose", exact: true }).click();
      await addRecipient(a, BOB.email);
      await fillSubject(composer, undone);
      await composer.getByRole("textbox", { name: "Message" }).click();
      await a.keyboard.type("Sent and taken back.");
      await expect(composer.getByText("Saved", { exact: false })).toBeVisible({ timeout: 15_000 });
      await composer.getByRole("button", { name: "Send", exact: true }).click();
      await a.getByRole("button", { name: "Undo" }).click();
      await expect(composer).toBeVisible();
      await serverDown();
      await setTabOffline(a, false);
      await a.reload();
      await expect(a.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      await folder(a, "Drafts").click();
      await row(a, undone).click();
      // An HTML body shows in a sandboxed frame.
      await expect(a.frameLocator(".mail-thread iframe").first().locator("body")).toContainText(
        "Sent and taken back.",
      );
      await serverUp();
      await setTabOffline(a, true);
      await setTabOffline(a, false);
      await oneDraftWith(undone, "Sent and taken back.", "the undone draft is stored, not sent");
      expect(await find(TEAMMATE, undone)).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("what you type in a new message stays where you type it while the page is busy (#3102)", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const context = await openUser(browser, OWNER);
    const page = (await context.newPage()) as Tab;
    try {
      const frames = await holdableAnimationFrames(page);
      await openMail(page);
      await expect(page.getByRole("region", { name: "Personal" })).toBeVisible({
        timeout: 45_000,
      });
      // A busy page draws late: the composer opens and the person types before the next frame.
      await frames.hold();
      await page.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = page.getByRole("dialog");
      const to = dialog.getByRole("combobox", { name: "To" });
      await expect(to).toBeFocused();
      await page.keyboard.type("bob@exa");
      await frames.release();
      await page.keyboard.type("mple.test");
      // Nothing took the caret: the address is still being typed, not a chip.
      await expect(to).toBeFocused();
      await expect(to).toHaveValue("bob@example.test");
      await expect(dialog.getByRole("button", { name: /^Remove / })).toHaveCount(0);

      // The same for the subject, typed the moment the chip appears.
      await to.press("Enter");
      await expect(dialog.getByRole("button", { name: /^Remove / })).toHaveCount(1);
      const subject = dialog.getByRole("textbox", { name: "Subject" });
      // Keyboard only, no click: the first chip must not move the caret into the body.
      for (
        let i = 0;
        i < 6 && !(await subject.evaluate((el) => el === document.activeElement));
        i++
      ) {
        await page.keyboard.press("Tab");
      }
      await expect(subject).toBeFocused();
      await frames.hold();
      await page.keyboard.type("Typed while busy");
      await frames.release();
      await page.keyboard.type(" stays");
      await expect(subject).toBeFocused();
      await expect(subject).toHaveValue("Typed while busy stays");
    } finally {
      await context.close();
    }
  });

  test("snooze is kept by the server: hidden after a reload and on another device, back unread when its time passes", async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const subject = `${RUN} snooze me`;
    await bobSends(subject, "Snooze this one.");
    const context = await openUser(browser, OWNER);
    const a = await context.newPage();
    const other = await openUser(browser, OWNER);
    const b = await other.newPage();
    const listRow = (page: Page) =>
      page
        .getByRole("button")
        .filter({ has: page.getByRole("heading", { name: subject, exact: true }) });
    const snoozedUntil = async () => {
      const [email] = await find(OWNER, subject);
      const accountId = await personalAccount(OWNER);
      const got = result<{ list: Array<{ snoozedUntil: string | null }> }>(
        await jmap(OWNER, [
          ["Email/get", { accountId, ids: [email.id], properties: ["snoozedUntil"] }, "g"],
        ]),
        "g",
      );
      return { id: email.id, accountId, until: got.list[0]?.snoozedUntil ?? null };
    };
    try {
      await openMail(a);
      await fetchUntilVisible(a, subject);
      await listRow(a).first().click();
      await expect(a.locator(".mail-thread")).toContainText("Snooze this one.");
      await a.getByRole("button", { name: "Snooze", exact: true }).first().click();
      await a.getByRole("menuitem", { name: /^Tomorrow/ }).click();
      await expect(listRow(a)).toHaveCount(0, { timeout: 15_000 });
      const stored = await waitFor(
        snoozedUntil,
        (s) => s.until !== null,
        "the snooze reaches the server",
      );

      // A reload, and another device with its own cold browser: still hidden.
      await openMail(a);
      await expect(listRow(a)).toHaveCount(0);
      await openMail(b);
      await expect(listRow(b)).toHaveCount(0);

      // It comes back half a minute from now: the per-minute task brings it back unread.
      const soon = new Date(Date.now() + 30_000).toISOString().replace(/\.\d{3}Z$/, "Z");
      await jmap(OWNER, [
        [
          "Email/set",
          { accountId: stored.accountId, update: { [stored.id]: { snoozedUntil: soon } } },
          "s",
        ],
      ]);
      await waitFor(
        () => find(OWNER, subject),
        (list) => list.length > 0 && list.every((email) => !email.keywords.$seen),
        "the scheduler marks it unread when it comes back",
        180_000,
      );
      await expect(listRow(a).first()).toBeVisible({ timeout: 60_000 });
      await expect(listRow(b).first()).toBeVisible({ timeout: 60_000 });
    } finally {
      await context.close();
      await other.close();
    }
  });

  test("send later goes out from the server with the browser closed: once, one copy in Sent", async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const subject = `${RUN} sent later`;
    const aliceAccount = await personalAccount(OWNER);
    const drafts = await roleMailbox(OWNER, aliceAccount, "drafts");
    const sent = await roleMailbox(OWNER, aliceAccount, "sent");
    const context = await openUser(browser, OWNER);
    const a = await context.newPage();
    try {
      await openMail(a);
      await a.getByRole("button", { name: "Compose", exact: true }).click();
      const dialog = a.getByRole("dialog");
      await addRecipient(a, BOB.email);
      await fillSubject(dialog, subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await a.keyboard.type("Sent while nobody had the app open.");
      await dialog.getByRole("button", { name: "More send options" }).click();
      await a.getByRole("menuitem", { name: /^Tomorrow/ }).click();
      await expect(dialog).toBeHidden();
      await waitFor(
        () => find(OWNER, subject),
        (list) => list.length === 1 && Boolean(list[0].mailboxIds[drafts]),
        "the message waits in Drafts on the server",
        60_000,
      );
      // Open it from Drafts and change it: still one draft, still with its time.
      await folder(a, "Drafts").click();
      await row(a, subject).click();
      await a.getByRole("button", { name: "Edit draft" }).first().click();
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await a.keyboard.press("ControlOrMeta+End");
      await a.keyboard.type(" Edited later.");
      // Closing the composer stores the draft.
      await a.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await waitFor(
        async () => {
          const list = await find(OWNER, subject);
          if (list.length !== 1) return { count: list.length, sendAt: null };
          const got = result<{ list: Array<{ sendAt: string | null; preview: string }> }>(
            await jmap(OWNER, [
              [
                "Email/get",
                { accountId: aliceAccount, ids: [list[0].id], properties: ["sendAt", "preview"] },
                "g",
              ],
            ]),
            "g",
          );
          return { count: 1, sendAt: got.list[0]?.sendAt ?? null, preview: got.list[0]?.preview };
        },
        (state) =>
          state.count === 1 && Boolean(state.sendAt) && /Edited later/.test(state.preview ?? ""),
        "the edited draft replaces the first one and keeps its time",
        60_000,
      );
    } finally {
      await context.close();
    }

    // The browser is closed. Its time comes: the per-minute task sends it.
    const [waiting] = await find(OWNER, subject);
    const got = result<{ list: Array<{ sendAt: string | null }> }>(
      await jmap(OWNER, [
        ["Email/get", { accountId: aliceAccount, ids: [waiting.id], properties: ["sendAt"] }, "g"],
      ]),
      "g",
    );
    expect(got.list[0]?.sendAt).toBeTruthy();
    const now = new Date(Date.now() + 2_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    await jmap(OWNER, [
      ["Email/set", { accountId: aliceAccount, update: { [waiting.id]: { sendAt: now } } }, "s"],
    ]);
    await waitFor(
      () => find(TEAMMATE, subject),
      (list) => list.length > 0,
      "bob receives the message sent later",
      180_000,
    );
    await waitFor(
      () => find(OWNER, subject),
      (list) => list.length === 1 && Boolean(list[0].mailboxIds[sent]),
      "it moves from Drafts to Sent",
      120_000,
    );
    const [received] = await find(TEAMMATE, subject);
    const bobAccount = await personalAccount(TEAMMATE);
    const text = result<{ list: Array<{ preview: string }> }>(
      await jmap(TEAMMATE, [
        ["Email/get", { accountId: bobAccount, ids: [received.id], properties: ["preview"] }, "p"],
      ]),
      "p",
    ).list[0]?.preview;
    expect(text).toContain("Edited later.");
    // Another run or two must not send it again.
    await new Promise((resolve) => setTimeout(resolve, 75_000));
    expect(await find(TEAMMATE, subject)).toHaveLength(1);
    const mine = await find(OWNER, subject);
    expect(mine).toHaveLength(1);
    expect(mine[0].mailboxIds[sent]).toBe(true);
  });

  test("remote images wait behind the banner and load only through the image proxy", async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const subject = `${RUN} Remote image`;
    const remoteHost = "images.remote-sender.invalid";
    await bobSends(
      subject,
      "A newsletter with a picture.",
      `<p>Newsletter</p><img src="https://${remoteHost}/header.png" alt="Header">`,
    );
    const context = await openUser(browser, OWNER);
    const page = await context.newPage();
    // Requests to the sender's host, and how each ended: only ever blocked by the frame's policy.
    const senderHost: string[] = [];
    const proxied: string[] = [];
    const proxyStatus: number[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/api/v1/mail/images")) proxied.push(request.url());
    });
    page.on("requestfailed", (request) => {
      if (new URL(request.url()).host === remoteHost) {
        senderHost.push(request.failure()?.errorText ?? "failed");
      }
    });
    page.on("requestfinished", (request) => {
      if (new URL(request.url()).host === remoteHost) senderHost.push("sent");
    });
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.endsWith("/api/v1/mail/images")) {
        proxyStatus.push(response.status());
      }
    });
    try {
      await openMail(page);
      await fetchUntilVisible(page, subject);
      await row(page, subject).click();
      const banner = page.getByRole("status").filter({ hasText: "Images from the web are hidden" });
      await expect(banner).toBeVisible({ timeout: 20_000 });
      // Opening the message fetched no image at all.
      expect(proxied).toEqual([]);
      await banner.getByRole("button", { name: "Load images" }).click();
      await expect(banner).toBeHidden();
      await expect.poll(() => proxied.length, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(new URL(proxied[0]).searchParams.get("url")).toBe(`https://${remoteHost}/header.png`);
      // The proxy answered a signed-in request: the app fetches it with the session (an <img>
      // could not), so this is never 401. The test host does not exist, so it finds nothing.
      await expect.poll(() => proxyStatus.length, { timeout: 15_000 }).toBeGreaterThan(0);
      expect(proxyStatus.filter((status) => status === 401)).toEqual([]);
      // Nothing ever left the browser for the sender's host: the frame's policy blocks it.
      // Chromium names that end "csp" (net::ERR_BLOCKED_BY_CSP in other builds).
      expect(senderHost.filter((end) => !/^csp$|BLOCKED_BY_CSP/.test(end))).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a search on a shared device finds old mail through the server, one request per mailbox", async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const subject = `${RUN} search minutes`;
    const word = `quokka${Date.now().toString(36)}`;
    const accountId = await personalAccount(OWNER);
    const archive = await roleMailbox(OWNER, accountId, "archive").catch(() =>
      roleMailbox(OWNER, accountId, "inbox"),
    );
    // Old mail whose word sits deep in the body: past the preview, so only the server finds it.
    const body = `${"Filler line about nothing much.\n".repeat(400)}The ${word} plan.`;
    const created = await jmap(OWNER, [
      [
        "Email/set",
        {
          accountId,
          create: {
            m: {
              mailboxIds: { [archive]: true },
              keywords: { $seen: true },
              // A note the account stored itself: a message's sender is the account's own address.
              from: [{ name: ALICE.name, email: ALICE.email }],
              to: [{ name: BOB.name, email: BOB.email }],
              subject,
              receivedAt: "2019-03-01T10:00:00Z",
              bodyValues: { t: { value: body } },
              textBody: [{ partId: "t", type: "text/plain" }],
            },
          },
        },
        "e",
      ],
    ]);
    expect(
      result<{ created?: Record<string, unknown> }>(created, "e").created?.m,
      JSON.stringify(created).slice(0, 400),
    ).toBeTruthy();
    const session = (await api(OWNER, "GET", "/jmap/session")).json as {
      accounts: Record<string, { accountCapabilities: Record<string, unknown> }>;
    };
    const mailboxes = Object.values(session.accounts).filter(
      (account) => "urn:ietf:params:jmap:mail" in account.accountCapabilities,
    ).length;

    const context = await openUser(browser, OWNER);
    await context.addInitScript(() => {
      localStorage.setItem(
        "wgw.device.storagePolicy",
        JSON.stringify({ version: 1, profile: "shared", modes: {}, budgets: {} }),
      );
    });
    const page = await context.newPage();
    try {
      await openMail(page);
      const searches: string[] = [];
      page.on("request", (request) => {
        const sent = request.postData() ?? "";
        if (request.method() === "POST" && sent.includes(`"text":"${word}"`)) {
          searches.push(JSON.parse(sent).methodCalls[0][1].accountId as string);
        }
      });
      await page.getByPlaceholder("Search mail").fill(word);
      await expect(row(page, subject)).toBeVisible({ timeout: 30_000 });
      // Typing stopped once: one request per mailbox, each mailbox once.
      await page.waitForTimeout(1_500);
      expect(searches).toHaveLength(mailboxes);
      expect(new Set(searches).size).toBe(mailboxes);
    } finally {
      await context.close();
    }
  });

  test("production build, no network at all: the page and the list come from the device; a star, a move and a send go out once", async ({
    browser,
  }) => {
    test.setTimeout(420_000);
    const moved = `${RUN} move me`;
    const subject = `${RUN} sent offline`;
    // A cold browser: a context of its own, nothing cached before this test.
    const context = await openUser(browser, OWNER);
    const a = await context.newPage();
    const listRow = (page: Page, name: string) =>
      page
        .getByRole("button")
        .filter({ has: page.getByRole("heading", { name, exact: true }) })
        .first();
    try {
      await openMail(a);
      const worker = await a.evaluate(async () => {
        if (!("serviceWorker" in navigator)) return false;
        const ready = await Promise.race([
          navigator.serviceWorker.ready.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 15_000)),
        ]);
        return ready;
      });
      test.skip(!worker, "Needs the production build with its service worker (vite preview).");
      await a.reload();
      await expect(a.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      // An earlier test starred Quarterly plan: start this one without the star.
      const aliceAccount = await personalAccount(OWNER);
      const plan = (await find(OWNER, "Quarterly plan")).map((email) => email.id);
      await jmap(OWNER, [
        [
          "Email/set",
          {
            accountId: aliceAccount,
            update: Object.fromEntries(plan.map((id) => [id, { "keywords/$flagged": null }])),
          },
          "u",
        ],
      ]);
      await bobSends(moved, "Move this one.");
      await fetchUntilVisible(a, moved);
      await expect(listRow(a, "Quarterly plan").getByRole("img", { name: "Star" })).toBeHidden({
        timeout: 30_000,
      });
      await row(a, "Quarterly plan").click();
      await expect(a.locator(".mail-thread")).toContainText("budget");

      // No network: the service worker serves the page, the device the list and the body.
      await context.setOffline(true);
      await a.reload();
      await expect(a.getByRole("heading", { name: "All inboxes" })).toBeVisible({
        timeout: 45_000,
      });
      await row(a, "Quarterly plan").click();
      await expect(a.locator(".mail-thread")).toContainText("budget");

      // Star it, move the other one to Projects, and write a message.
      await a.getByRole("button", { name: "More actions" }).first().click();
      const star = a.getByRole("menuitem", { name: "Star" });
      if (await star.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await star.click();
      } else {
        await a.keyboard.press("Escape");
        await listRow(a, "Quarterly plan").getByRole("button", { name: "Star" }).click();
      }
      await expect(listRow(a, "Quarterly plan").getByRole("img", { name: "Star" })).toBeVisible();
      await row(a, moved).click();
      await a.getByRole("button", { name: "Move to…" }).click();
      const move = a.getByRole("dialog");
      await move
        .getByRole("option", { name: /Projects/ })
        .first()
        .click();
      await move.getByRole("button", { name: /^Move to/ }).click();
      await expect(row(a, moved)).toBeHidden({ timeout: 15_000 });
      await a.getByRole("button", { name: "Compose" }).click();
      const dialog = a.getByRole("dialog");
      await addRecipient(a, BOB.email);
      await dialog.getByRole("textbox", { name: "Subject" }).fill(subject);
      await dialog.getByRole("textbox", { name: "Message" }).click();
      await a.keyboard.type("Written without a network.");
      await dialog.getByRole("button", { name: "Send", exact: true }).click();
      await expect(dialog).toBeHidden();

      // Refresh mid-state, and a second tab, both still without a network: all three wait.
      await a.reload();
      await expect(listRow(a, "Quarterly plan").getByRole("img", { name: "Star" })).toBeVisible({
        timeout: 45_000,
      });
      await expect(row(a, moved)).toBeHidden();
      const b = await context.newPage();
      await b.goto("/mail");
      await expect(listRow(b, "Quarterly plan").getByRole("img", { name: "Star" })).toBeVisible({
        timeout: 45_000,
      });
      await expect(row(b, moved)).toBeHidden();
      expect(await find(TEAMMATE, subject)).toEqual([]);

      // The network comes back: everything goes out, once.
      await context.setOffline(false);
      await waitFor(
        () => find(TEAMMATE, subject),
        (list) => list.length > 0,
        "bob receives the message written offline",
      );
      const projects = await roleMailbox(OWNER, aliceAccount, "Projects");
      const sent = await roleMailbox(OWNER, aliceAccount, "sent");
      await waitFor(
        () => find(OWNER, moved),
        (list) => list.length === 1 && Boolean(list[0]?.mailboxIds[projects]),
        "moved to Projects on the server",
      );
      await waitFor(
        () => find(OWNER, "Quarterly plan"),
        (list) => list.some((email) => email.keywords.$flagged),
        "the star reaches the server",
      );
      // Give the other tab's flush time to do harm, then count.
      await a.waitForTimeout(10_000);
      expect(await find(TEAMMATE, subject)).toHaveLength(1);
      const mine = await find(OWNER, subject);
      expect(mine).toHaveLength(1);
      expect(mine.filter((email) => email.mailboxIds[sent])).toHaveLength(1);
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
      await connectThroughDialog(dialog, { ...BOB, name: "Team inbox" });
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
      const sidebar = memberPage.locator(".mail-sidebar, nav, aside");
      await expect(sidebar.getByText("Team", { exact: true }).first()).toBeVisible({
        timeout: 30_000,
      });

      // The suite's Team/Project filter narrows Mail like the other apps (#401).
      const personal = sidebar.getByText("Personal", { exact: true }).first();
      await expect(personal).toBeVisible();
      const pick = async (option: string) => {
        await memberPage.getByRole("combobox", { name: "Project" }).click();
        await memberPage.getByRole("option", { name: option, exact: true }).click();
      };
      await pick("All in Team");
      await expect(personal).toBeHidden({ timeout: 10_000 });
      await expect(sidebar.getByText("Team", { exact: true }).first()).toBeVisible();
      await pick("All in Personal");
      await expect(personal).toBeVisible({ timeout: 10_000 });
      await expect(sidebar.getByText("Team", { exact: true })).toHaveCount(0);
      await pick("All Teams");
      await expect(sidebar.getByText("Team", { exact: true }).first()).toBeVisible();
      await expect(personal).toBeVisible();
    } finally {
      await memberContext.close();
      await api(OWNER, "DELETE", "/teams/team/mail/account");
    }
  });

  test("signatures live in the account: shared across tabs by push, edited offline, no duplicate after a reload", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const context = await openUser(browser, OWNER);
    const tabA = (await context.newPage()) as Tab;
    const tabB = (await context.newPage()) as Tab;
    const signatures = () =>
      jmap(OWNER, [["MailSignature/get", { accountId: OWNER, ids: null }, "s"]]);
    try {
      // Start clean: no signature from an earlier run.
      const before = result<{ list: Array<{ id: string }> }>(await signatures(), "s").list;
      if (before.length > 0) {
        await jmap(OWNER, [
          ["MailSignature/set", { accountId: OWNER, destroy: before.map(({ id }) => id) }, "d"],
        ]);
      }
      await openMail(tabB);
      await openMail(tabA);

      // Tab A: a signature for Personal in Settings → Mail.
      await tabA.getByRole("button", { name: "Settings", exact: true }).click();
      const settings = tabA.getByRole("dialog");
      await settings.getByRole("button", { name: "New signature" }).click();
      const editor = tabA.getByRole("dialog", { name: "New signature" });
      await editor.getByLabel("Name").fill("Desk");
      await editor.getByLabel("Text").fill("Support desk");
      await editor.getByRole("button", { name: "Save" }).click();
      await expect(settings.getByText("Desk")).toBeVisible({ timeout: 20_000 });

      // Tab B, no reload: New email starts with it.
      // The push may land after the click; the open draft takes the signature when it does.
      await tabB.getByRole("button", { name: "New email", exact: true }).click();
      await expect(tabB.getByRole("dialog")).toContainText("Support desk", { timeout: 30_000 });
      await tabB.keyboard.press("Escape");

      // Tab B edits it; tab A shows the new text without a reload.
      await tabB.getByRole("button", { name: "Settings", exact: true }).click();
      const settingsB = tabB.getByRole("dialog");
      await settingsB.getByRole("button", { name: "Edit: Desk" }).click();
      const editorB = tabB.getByRole("dialog", { name: "Edit signature" });
      await editorB.getByLabel("Text").fill("Support desk 2");
      await editorB.getByRole("button", { name: "Save" }).click();
      await expect
        .poll(
          async () =>
            result<{ list: Array<{ text: string }> }>(await signatures(), "s").list.map(
              (row) => row.text,
            ),
          { timeout: 20_000 },
        )
        .toEqual(["Support desk 2"]);
      // The editor takes the text when it opens: reopen it until tab A has the pushed change.
      await expect(async () => {
        await settings.getByRole("button", { name: "Edit: Desk" }).click();
        try {
          await expect(tabA.getByLabel("Text")).toHaveValue("Support desk 2", { timeout: 2_000 });
        } catch (error) {
          await tabA.keyboard.press("Escape");
          throw error;
        }
      }).toPass({ timeout: 30_000 });

      // Tab A reloads in the middle of an edit: still one signature, no duplicate.
      await tabA.getByLabel("Text").fill("Half typed");
      await tabA.reload();
      await tabA.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(tabA.getByRole("dialog").getByText("Desk")).toHaveCount(1, { timeout: 30_000 });
      expect(result<{ list: unknown[] }>(await signatures(), "s").list).toHaveLength(1);

      // Offline: the device copy lists it, and an edit shows at once, waiting to sync.
      // The dev server has no service worker: block the API, not the shell, for the reload.
      await context.route("**/api/v1/**", (route) => route.abort("failed"));
      await tabA.reload();
      await setTabOffline(tabA, true);
      await tabA.getByRole("button", { name: "Settings", exact: true }).click();
      const offline = tabA.getByRole("dialog");
      await expect(offline.getByText("Desk")).toBeVisible({ timeout: 30_000 });
      await offline.getByRole("button", { name: "Edit: Desk" }).click();
      await tabA.getByLabel("Text").fill("Support desk 3");
      await tabA
        .getByRole("dialog", { name: "Edit signature" })
        .getByRole("button", { name: "Save" })
        .click();
      await expect(offline.getByRole("img", { name: "Pending sync" })).toBeVisible();

      // A reload while still offline keeps the edit and its place in the queue.
      await tabA.reload();
      await tabA.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(tabA.getByRole("dialog").getByRole("img", { name: "Pending sync" })).toBeVisible(
        {
          timeout: 30_000,
        },
      );

      // Back online: the queue goes to the server and the dot goes away.
      await context.unroute("**/api/v1/**");
      await setTabOffline(tabA, false);
      await expect
        .poll(
          async () =>
            result<{ list: Array<{ text: string }> }>(await signatures(), "s").list.map(
              (row) => row.text,
            ),
          { timeout: 30_000 },
        )
        .toEqual(["Support desk 3"]);
      await expect(tabA.getByRole("dialog").getByRole("img", { name: "Pending sync" })).toHaveCount(
        0,
        {
          timeout: 30_000,
        },
      );
    } finally {
      const rows = result<{ list: Array<{ id: string }> }>(await signatures(), "s").list;
      if (rows.length > 0) {
        await jmap(OWNER, [
          ["MailSignature/set", { accountId: OWNER, destroy: rows.map(({ id }) => id) }, "d"],
        ]);
      }
      await context.close();
    }
  });
});
