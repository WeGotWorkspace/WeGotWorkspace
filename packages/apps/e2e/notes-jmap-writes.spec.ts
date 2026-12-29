// Notes writes go over JMAP (live app and API): create, tag, star, move and
// delete are each a Note/set, an edit queued offline lands on reconnect, and a
// stale edit is refused per note (`wgw:etagMismatch`), re-read and merged.
// The app sends no request to the deprecated notes CRUD routes; the collab
// body (`PUT /notes/items/{id}`) is not CRUD and stays REST.
import { expect, test, type BrowserContext } from "./helpers/live-test";
import {
  createNoteJmap,
  deleteNoteJmap,
  isNotesRestCrud,
  jmapCalls,
  readNoteJmap,
  updateNoteJmap,
} from "./helpers/notes-jmap";
import { NOTE_EDITOR } from "./helpers/notes-live";
import {
  converge,
  ensureTeamNotebook,
  moveOpenNote,
  openNotesTab,
  openUser,
  OWNER,
  PRIVATE_NOTEBOOK,
  PRIVATE_NOTEBOOK_NAME,
  serverNote,
  setTabOffline,
  sleep,
  TEAM_NOTEBOOK_NAME,
  warmUpApp,
  type Tab,
} from "./helpers/notes-matrix";

test.use({ storageState: { cookies: [], origins: [] } });

/** Past the 2.5 s undo delay and the autosave debounce, so the save is queued. */
const QUEUED_MS = 4_000;

/** What the app sent: notes CRUD REST calls, and Note/set writes by kind. */
function recordTraffic(context: BrowserContext) {
  const seen = { rest: [] as string[], create: 0, update: 0, destroy: 0, etagMismatch: 0 };
  context.on("request", (request) => {
    if (isNotesRestCrud(request)) seen.rest.push(`${request.method()} ${request.url()}`);
    for (const [name, args] of jmapCalls(request)) {
      if (name !== "Note/set") continue;
      if (args.create) seen.create += 1;
      if (args.update) seen.update += 1;
      if (args.destroy) seen.destroy += 1;
    }
  });
  context.on("response", async (response) => {
    if (jmapCalls(response.request()).length === 0) return;
    const text = await response.text().catch(() => "");
    if (text.includes("wgw:etagMismatch")) seen.etagMismatch += 1;
  });
  return seen;
}

/** Tags hold letters and hyphens only. */
function letters(n: number): string {
  return n
    .toString(26)
    .split("")
    .map((c) => String.fromCharCode(97 + parseInt(c, 26)))
    .join("");
}

async function showAllItems(tab: Tab) {
  await tab
    .getByRole("button", { name: PRIVATE_NOTEBOOK_NAME, exact: true })
    .waitFor({ timeout: 60_000 });
  await tab
    .getByRole("button", { name: "All Items" })
    .click()
    .catch(() => undefined);
  await sleep(500);
}

async function openRow(tab: Tab, title: string) {
  await showAllItems(tab);
  await tab.locator(".list-item__button", { hasText: title }).first().click({ timeout: 30_000 });
  await tab.locator(".note-detail-view__title").waitFor({ timeout: 15_000 });
  await sleep(1_000);
}

/** A button while the note has no tags, a combobox once it has one. */
async function addTag(tab: Tab, tag: string) {
  const field = tab
    .getByRole("button", { name: "Add tag" })
    .or(tab.getByRole("combobox", { name: "Add tag" }));
  await field.first().click();
  await tab.keyboard.type(tag, { delay: 20 });
  await tab.keyboard.press("Enter");
  await tab.getByRole("button", { name: `Remove tag ${tag}` }).waitFor({ timeout: 5_000 });
  await tab.keyboard.press("Escape");
}

async function landed<T>(what: string, read: () => Promise<T>, want: (value: T) => boolean) {
  await expect
    .poll(async () => want(await read()), { message: what, timeout: 60_000, intervals: [1_000] })
    .toBe(true);
}

function annotate(events: string[]) {
  for (const event of events)
    test.info().annotations.push({ type: "page error", description: event });
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  await ensureTeamNotebook();
  await warmUpApp(browser);
});

test("create, tag, star, move and delete each go out as Note/set, never REST", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const events: string[] = [];
  const run = letters(Date.now());
  const title = `jmap writes ${run}`;
  const tag = `jmap-${run}`;
  const context = await openUser(browser, OWNER);
  const seen = recordTraffic(context);
  let uid = "";
  try {
    const a = await openNotesTab(context, OWNER, "A", events);
    await showAllItems(a);

    // Create.
    await a.getByRole("button", { name: "New note" }).click();
    const titleField = a.locator(".note-detail-view__title");
    await titleField.waitFor({ timeout: 15_000 });
    await sleep(800);
    await titleField.click();
    await titleField.pressSequentially(title, { delay: 20 });
    const body = a.locator(NOTE_EDITOR).first();
    await body.click();
    await body.pressSequentially(`body ${run}`, { delay: 20 });
    uid = new URL(a.url()).pathname.split("/").pop() ?? "";
    expect(uid).toMatch(/^[0-9a-f-]{36}$/);
    await landed(
      "the note is created",
      () => serverNote(OWNER, uid),
      (n) => n?.title === title,
    );
    expect(seen.create, "the create was a Note/set").toBeGreaterThan(0);

    // Tag.
    await addTag(a, tag);
    await landed(
      "the tag lands",
      () => serverNote(OWNER, uid),
      (n) => !!n?.tags.includes(tag),
    );

    // Star.
    await a.getByRole("button", { name: "Star", exact: true }).click();
    await landed(
      "the star lands",
      () => serverNote(OWNER, uid),
      (n) => n?.starred === true,
    );

    // Move to the shared notebook.
    await moveOpenNote(a, PRIVATE_NOTEBOOK_NAME, TEAM_NOTEBOOK_NAME);
    await landed(
      "the move lands",
      () => serverNote(OWNER, uid),
      (n) => n?.notebook === "e2e-notes-team",
    );
    expect(seen.update, "tag, star and move were Note/set updates").toBeGreaterThanOrEqual(3);
    expect(await converge([a], uid, 30_000), "the tab mirrors the server").toEqual({});

    // Delete: archive, then empty the archive.
    await a.getByRole("button", { name: "Archive", exact: true }).click();
    await landed(
      "the archive lands",
      () => serverNote(OWNER, uid),
      (n) => n?.archived === true,
    );
    await a.getByRole("button", { name: "Archived" }).click();
    await sleep(1_000);
    await a.getByRole("button", { name: "Empty archive" }).click();
    await a
      .getByRole("alertdialog")
      .or(a.getByRole("dialog"))
      .first()
      .getByRole("button", { name: /delete|empty/i })
      .last()
      .click();
    await landed(
      "the delete lands",
      () => serverNote(OWNER, uid),
      (n) => n === null,
    );
    expect(seen.destroy, "the delete was a Note/set destroy").toBeGreaterThan(0);

    expect(seen.rest, "no request to the notes CRUD routes").toEqual([]);
  } finally {
    annotate(events);
    await context.close().catch(() => undefined);
    if (uid) await deleteNoteJmap(uid).catch(() => undefined);
  }
});

test("a tag and a star made offline land on reconnect", async ({ browser }) => {
  test.setTimeout(240_000);
  const events: string[] = [];
  const run = letters(Date.now());
  const title = `jmap offline ${run}`;
  const tag = `off-${run}`;
  const uid = crypto.randomUUID();
  await createNoteJmap({ uid, notebookId: PRIVATE_NOTEBOOK, title, body: "offline" });
  const context = await openUser(browser, OWNER);
  const seen = recordTraffic(context);
  try {
    const a = await openNotesTab(context, OWNER, "A", events);
    await openRow(a, title);

    await setTabOffline(a, true);
    await addTag(a, tag);
    await a.getByRole("button", { name: "Star", exact: true }).click();
    await sleep(QUEUED_MS);
    const offline = await serverNote(OWNER, uid);
    expect(offline?.tags, "nothing reached the server while offline").toEqual([]);
    expect(offline?.starred).toBe(false);

    await setTabOffline(a, false);
    await landed(
      "the queued tag and star land",
      () => serverNote(OWNER, uid),
      (n) => !!n?.tags.includes(tag) && n.starred === true,
    );
    expect(await converge([a], uid, 30_000), "the tab mirrors the server").toEqual({});

    await a.reload();
    await a.getByRole("button", { name: "New note" }).waitFor({ timeout: 60_000 });
    await sleep(2_000);
    await showAllItems(a);
    expect(await converge([a], uid, 30_000), "still in sync after a reload").toEqual({});
    expect(seen.rest, "no request to the notes CRUD routes").toEqual([]);
  } finally {
    annotate(events);
    await context.close().catch(() => undefined);
    await deleteNoteJmap(uid).catch(() => undefined);
  }
});

test("a stale offline tag edit is refused for that note, re-read and merged", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const events: string[] = [];
  const run = letters(Date.now());
  const title = `jmap conflict ${run}`;
  const base = `base-${run}`;
  const local = `local-${run}`;
  const remote = `remote-${run}`;
  const uid = crypto.randomUUID();
  await createNoteJmap({
    uid,
    notebookId: PRIVATE_NOTEBOOK,
    title,
    body: "conflict",
    categories: [base],
  });
  const context = await openUser(browser, OWNER);
  const seen = recordTraffic(context);
  try {
    const a = await openNotesTab(context, OWNER, "A", events);
    await openRow(a, title);

    // The tab edits offline from the version it has...
    await setTabOffline(a, true);
    await addTag(a, local);
    await sleep(QUEUED_MS);

    // ...while another device changes the note, so the tab's etag is stale.
    const before = await readNoteJmap(uid);
    const refused = await updateNoteJmap(
      uid,
      { categories: [base, remote] },
      before?.etag ?? undefined,
    );
    expect(refused, "the other device's edit is taken").toBeNull();

    await setTabOffline(a, false);
    await landed(
      "both edits survive on the server",
      () => serverNote(OWNER, uid),
      (n) => JSON.stringify(n?.tags) === JSON.stringify([base, local, remote].sort()),
    );
    expect(seen.etagMismatch, "the stale save was refused as wgw:etagMismatch").toBeGreaterThan(0);
    expect(await converge([a], uid, 30_000), "the tab shows the merged tags").toEqual({});
    expect(seen.rest, "no request to the notes CRUD routes").toEqual([]);
  } finally {
    annotate(events);
    await context.close().catch(() => undefined);
    await deleteNoteJmap(uid).catch(() => undefined);
  }
});
