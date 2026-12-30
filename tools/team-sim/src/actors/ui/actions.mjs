import { USING, getTask, jmap, jmap1, setOk, tasksOnList } from "../../client/jmap.mjs";
import { roomCode } from "../../client/ids.mjs";
import { need } from "../api/collab.mjs";
import { HarnessDoubt } from "../doubt.mjs";
import { fileBytes } from "../api/files.mjs";

const T = 30000;
const settle = (page, ms = 2500) => page.waitForTimeout(ms);
const online = (page) => page.locator('[data-connectivity="online"]').first().waitFor({ timeout: T }).catch(() => {});

/** Emoji render as images in chat, so match on the text before the first one. */
const plainPrefix = (text) => text.split(/\p{Extended_Pictographic}/u)[0].trim().slice(0, 60);

/** Polls `fn` every 2 s until it returns something truthy or `ms` runs out; returns the last value. */
async function pollFor(fn, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v || Date.now() > until) return v;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** Types at the end of a ProseMirror editor. */
async function typeAtEnd(page, editor, text) {
  await editor.click({ timeout: T });
  // Ctrl/Cmd+End is not "end of document" on every platform: put the caret there directly.
  await editor.evaluate((el) => {
    const sel = window.getSelection();
    sel.selectAllChildren(el);
    sel.collapseToEnd();
  });
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(text);
}

/** The flags the planner set: offline mid-edit, a reload mid-action, a second tab. */
async function withFlags(b, a, during) {
  const { page, context } = b;
  if (a.flags?.offline) {
    await context.setOffline(true);
    try {
      await during();
      await settle(page, 4000);
    } finally {
      await context.setOffline(false);
    }
    await online(page);
    await settle(page, 5000);
    return "edited offline, then back online";
  }
  if (a.flags?.secondTab) {
    const second = await context.newPage();
    await second.goto(page.url());
    await during();
    await settle(second, 3000);
    b.second = second;
    return "second tab open";
  }
  await during();
  if (a.flags?.reload) {
    await page.reload();
    await online(page);
    return "reloaded mid-action";
  }
  return null;
}

/**
 * On a phone the app's sidebar is a drawer. Show it to reach New note; when a
 * link opens with the drawer over the screen, tap beside it (its own Hide
 * button sits under the drawer's app icon).
 */
async function phoneSidebar(b, show, ctx) {
  if (b.device !== "phone") return;
  const { page } = b;
  if (show) {
    const toggle = page.getByRole("button", { name: /^Show sidebar/ }).first();
    if (await toggle.isVisible().catch(() => false)) {
      await toggle.click();
      await settle(page, 600);
    }
    return;
  }
  if ((await page.locator("aside.app-sidebar").first().getAttribute("data-open").catch(() => null)) !== "true") return;
  ctx?.friction?.({ what: "On a phone, a channel link opens with the sidebar over the conversation", workaround: "tap beside the sidebar to close it", source: "device" });
  const vp = page.viewportSize();
  await page.mouse.click(vp.width - 20, Math.round(vp.height / 2));
  await settle(page, 600);
}

async function chatComposer(page) {
  const composer = page.locator(".meet-workspace__chat-composer .ProseMirror").first();
  await composer.waitFor({ timeout: T });
  return composer;
}

/** Each returns `{ ids?, extra?, note? }` like the API executors. */
export const uiActions = {
  async "chat.post"(b, a, ctx) {
    const ch = need(ctx, a.params.channel);
    const { page } = b;
    await b.open(`/meet/channels/${encodeURIComponent(ch.ids.channelId)}`, async () => {
      await online(page);
      await chatComposer(page);
    });
    await phoneSidebar(b, false, ctx);
    const note = await withFlags(b, a, async () => {
      const composer = await chatComposer(page);
      await composer.click();
      await page.keyboard.insertText(a.params.text);
      await page.keyboard.press("Enter");
    });
    await b.wait("message shown", () => page.locator(".chat-message__body", { hasText: plainPrefix(a.params.text) }).first().waitFor({ timeout: T }));
    if (b.second) {
      await b.second.locator(".chat-message__body", { hasText: plainPrefix(a.params.text) }).first().waitFor({ timeout: T });
      await b.second.close();
      b.second = null;
    }
    // The app shows a message before it is sent; a busy server can take a while. Lost is a failure, late is friction.
    const t0 = Date.now();
    const msg = await b.wait("message reached the server", () =>
      pollFor(async () => {
        const { list } = await ctx.client(a.persona).get(`/api/v1/chat/channels/${encodeURIComponent(ch.ids.channelId)}/messages?limit=30`);
        return list.find((m) => m.body?.includes(a.params.text) && m.authorId === a.persona);
      }, 45000),
    );
    if (!msg) throw new Error("message shown in the browser is not on the server after 45 s");
    if (Date.now() - t0 > 5000) ctx.friction?.({ what: "A chat message shown as sent took more than 5 s to reach the server", workaround: "waited before telling anyone it was posted", source: "detected" });
    return { ids: { channelId: ch.ids.channelId, messageId: msg.id }, extra: { channel: a.params.channel }, note };
  },

  async "note.create"(b, a, ctx) {
    const { page } = b;
    // Starts the note as soon as New note is there, without waiting for the notebooks (#2055 fixed that loss; this keeps it fixed).
    await b.open("/notes", () => page.getByRole("button", { name: "New note" }).first().waitFor({ state: "attached", timeout: T }));
    await phoneSidebar(b, true);
    const before = await listedNoteIds(ctx, a.persona, a.params.title);
    await page.getByRole("button", { name: "New note" }).click({ timeout: T });
    const title = page.getByRole("textbox", { name: "Title" });
    await title.waitFor({ timeout: T });
    const note = await withFlags(b, a, async () => {
      await title.fill(a.params.title);
      await page.getByRole("textbox", { name: "Note" }).click();
      await page.keyboard.insertText(a.params.body.split("\n")[0]);
    });
    await settle(page, 4000);
    const found = await findNote(ctx, a.persona, a.params.title, page, before);
    if (!found) throw new Error(`note "${a.params.title}" typed in the browser is not on the server`);
    return { ids: { noteId: found.id }, extra: { title: a.params.title }, note };
  },

  async "note.edit"(b, a, ctx) {
    const n = need(ctx, a.params.note);
    const { page } = b;
    const editor = page.locator(".ProseMirror").first();
    await b.open(`/notes/all/${encodeURIComponent(n.ids.noteId)}`, () => editor.waitFor({ timeout: T }));
    await online(page);
    const note = await withFlags(b, a, () => typeAtEnd(page, editor, a.params.append));
    await settle(page, 4000);
    const saved = await b.wait("note saved on the server", () =>
      pollFor(async () => {
        const server = await readNote(ctx.client(a.persona), n.ids.noteId);
        return String(server?.body ?? "").includes(a.params.append.slice(2, 20));
      }, 30000),
    );
    if (!saved) throw new Error("note edit typed in the browser is not on the server after 30 s");
    return { note };
  },

  async "task.create"(b, a, ctx) {
    const list = need(ctx, a.params.list);
    const { page } = b;
    const box = page.getByRole("textbox", { name: "Quick add task" });
    await b.open(`/tasks/lists/${encodeURIComponent(list.ids.listId)}`, () => box.waitFor({ timeout: T }));
    const note = await withFlags(b, a, async () => {
      await box.fill(a.params.title);
      await box.press("Enter");
      await b.wait("task shown", () => page.locator(".tasks-list-row .list-item__title", { hasText: a.params.title }).first().waitFor({ timeout: T }));
    });
    await settle(page, 2000);
    const c = ctx.client(a.persona);
    const items = await tasksOnList(c, a.persona, list.ids.listId, ["id", "title", "created"]);
    const task = items.filter((t) => t.title === a.params.title).sort((x, y) => String(y.created ?? "").localeCompare(String(x.created ?? "")))[0];
    if (!task) throw new Error("task added in the browser is not on the server");
    const ids = { taskId: task.id, listId: list.ids.listId };
    if (!a.params.assignee) return { ids, extra: { status: "open", title: a.params.title }, note };
    await assignInBrowser(b, ctx, a, task.id);
    return { ids, extra: { status: "open", title: a.params.title, assignee: a.params.assignee }, note: [note, `assigned ${a.params.assignee} in the task`].filter(Boolean).join("; ") };
  },

  async "doc.suggest"(b, a, ctx) {
    const doc = need(ctx, a.params.doc);
    const { page } = b;
    const c = ctx.client(a.persona);
    const suggestions = async () => {
      const res = await c.request("GET", `/api/v1/files/threads?path=${encodeURIComponent(doc.ids.path)}`);
      return res.ok ? (res.json.list ?? []).filter((t) => t.kind === "suggestion" && !t.resolved && !t.archived) : null;
    };
    const before = new Set(((await suggestions()) ?? []).map((t) => t.id));
    const readFile = () => c.request("GET", `/api/v1/files/content?path=${encodeURIComponent(doc.ids.path)}`, { headers: { accept: "*/*" } });
    const slice = a.params.text.slice(0, 30);
    const countOf = (text) => text.split(slice).length - 1;
    const fileBefore = await readFile();
    if (!fileBefore.ok) throw new Error(`could not read the doc before suggesting (HTTP ${fileBefore.status})`);
    const occurrencesBefore = countOf(fileBefore.text);
    await openDoc(b, doc.ids.path);
    const toggle = page.locator(".docs-collab-suggest-controls").first();
    await toggle.waitFor({ timeout: T });
    await toggle.click();
    await b.wait("suggest mode on", () => page.locator('.docs-collab-suggest-controls[aria-pressed="true"]').first().waitFor({ timeout: T }));
    await typeAtEnd(page, page.locator(".ProseMirror").first(), a.params.text);
    await b.wait("suggestion card shown", () => page.locator(".docs-suggestion-card").first().waitFor({ timeout: T }));
    await waitSaved(b, page);
    const thread = await b.wait("suggestion on the server", () => pollFor(async () => ((await suggestions()) ?? []).find((t) => !before.has(t.id)), 30000));
    if (!thread) throw new Error("a suggestion made in the browser has no suggestion thread on the server");
    // A suggestion is not an edit: the stored file keeps the text without it until someone accepts.
    // The paragraph pool is small, so the doc may already hold the text: only more occurrences than before count.
    const res = await readFile();
    if (!res.ok) throw new Error(`could not read the doc after suggesting (HTTP ${res.status})`);
    if (countOf(res.text) > occurrencesBefore) throw new Error("suggested text landed in the file before anyone accepted it");
    return { note: "suggested an edit in Suggest mode" };
  },

  async "doc.edit"(b, a, ctx) {
    const doc = need(ctx, a.params.doc);
    const { page } = b;
    await openDoc(b, doc.ids.path);
    const editor = page.locator(".ProseMirror").first();
    const note = await withFlags(b, a, () => typeAtEnd(page, editor, a.params.append));
    await waitSaved(b, page);
    await expectDocContains(ctx, a.persona, doc.ids.path, a.params.append);
    return { note };
  },

  async "doc.cowrite"(b, a, ctx) {
    const doc = need(ctx, a.params.doc);
    const partner = await ctx.extraBrowser(a.params.partner);
    try {
      await Promise.all([openDoc(b, doc.ids.path), openDoc(partner, doc.ids.path)]);
      // Both type straight after opening (#2056 fixed losing that text; this keeps it fixed).
      const mine = `${ctx.world.persona(a.persona).displayName.split(" ")[0]}: ${a.params.text}`;
      const theirs = `${ctx.world.persona(a.params.partner).displayName.split(" ")[0]}: ${a.params.text.split(" ").reverse().join(" ")}`;
      await Promise.all([
        typeAtEnd(b.page, b.page.locator(".ProseMirror").first(), mine),
        typeAtEnd(partner.page, partner.page.locator(".ProseMirror").first(), theirs),
      ]);
      await Promise.all([waitSaved(b, b.page), waitSaved(partner, partner.page)]);
      // Playwright's WebKit reaches a peer only through the slower fallback (4-7 s); real Safari shows the
      // other person's text within a second (checked with safaridriver, 2026-11-23). Wait up to 15 s.
      const bothShown = (p) => p.locator(".ProseMirror").first().innerText().then((text) => text.includes(mine.slice(0, 25)) && text.includes(theirs.slice(0, 25)));
      const shown = await b.wait("each sees the other's text", () => pollFor(async () => (await bothShown(b.page)) && (await bothShown(partner.page)), 15000));
      if (!shown) throw new Error("co-writers do not see each other's text in the editor after 15 s");
      await expectDocContains(ctx, a.persona, doc.ids.path, mine);
      await expectDocContains(ctx, a.persona, doc.ids.path, theirs);
      return { note: `co-wrote with ${a.params.partner}` };
    } finally {
      await partner.close();
    }
  },

  async "cal.event"(b, a, ctx) {
    const { page } = b;
    const c = ctx.client(a.persona);
    const before = new Set((await jmap1(c, USING.calendars, "CalendarEvent/query", { accountId: a.persona })).ids ?? []);
    const day = a.params.start.slice(0, 10);
    await b.open(`/calendar/week/${day}`, () => page.locator(".calendar-workspace").waitFor({ timeout: T }));
    await page.getByRole("button", { name: "New event" }).click({ timeout: T });
    const dialog = page.getByRole("dialog", { name: "New event" });
    await dialog.waitFor({ timeout: T });
    await dialog.getByLabel("Title").fill(a.params.title);
    await dialog.getByRole("button", { name: "Save" }).click();
    await b.wait("event saved", () => dialog.waitFor({ state: "hidden", timeout: T }));
    await settle(page, 2000);
    // The new event is the one that was not there before: an invite with the same title may already be in this calendar.
    let fresh = (await b.wait("event saved on the server", () =>
      pollFor(async () => {
        const q = await jmap1(c, USING.calendars, "CalendarEvent/query", { accountId: a.persona });
        const ids = (q.ids ?? []).filter((x) => !before.has(x));
        return ids.length ? ids : null;
      }, 30000),
    )) ?? [];
    if (!fresh.length) throw new Error("the event saved in the browser is not on the server after 30 s");
    // Another persona's invite can land in this calendar while the dialog is open; keep the one with our title
    // (titles are unique within a night, so two with our title is a real duplicate).
    if (fresh.length > 1) {
      const got = await jmap1(c, USING.calendars, "CalendarEvent/get", { accountId: a.persona, ids: fresh, properties: ["title"] });
      const ours = (got.list ?? []).filter((e) => e.title === a.params.title).map((e) => e.id);
      if (ours.length > 1) throw new Error(`saving once in the browser created ${ours.length} events titled "${a.params.title}"`);
      if (!ours.length) throw new HarnessDoubt(`${fresh.length} new events after saving in the browser, none titled "${a.params.title}"`);
      fresh = ours;
    }
    const [id] = fresh;
    // Guests are added from the event's attendee field in real use; the harness adds them over JMAP.
    const participants = { org: { "@type": "Participant", email: ctx.world.email(a.persona), name: ctx.world.persona(a.persona).displayName, roles: { owner: true, attendee: true }, participationStatus: "accepted" } };
    for (const p of a.params.attendees) participants[`a-${p}`] = { "@type": "Participant", email: ctx.world.email(p), name: ctx.world.persona(p).displayName, roles: { attendee: true }, expectReply: true, participationStatus: "needs-action" };
    for (const [i, email] of (a.params.external ?? []).entries()) participants[`x${i}`] = { "@type": "Participant", email, name: email.split("@")[0], roles: { attendee: true }, expectReply: true, participationStatus: "needs-action" };
    setOk(await jmap1(c, USING.calendars, "CalendarEvent/set", { accountId: a.persona, update: { [id]: { participants } } }), "add attendees");
    const got = await jmap1(c, USING.calendars, "CalendarEvent/get", { accountId: a.persona, ids: [id], properties: ["uid", "start"] });
    for (const to of a.params.attendees) ctx.expectNotify({ to, domain: "calendar", action: "invite", from: a.persona, n: a.n, title: a.params.title });
    for (const to of a.params.external ?? []) ctx.expectMail({ to, n: a.n, title: a.params.title });
    return { ids: { eventId: id, uid: got.list?.[0]?.uid, calendarId: "default" }, extra: { attendees: a.params.attendees, external: a.params.external, title: a.params.title, start: `${got.list?.[0]?.start ?? a.params.start.slice(0, 19)}Z`.replace("ZZ", "Z") }, note: "time from the default slot; attendees added over JMAP" };
  },

  async "contact.create"(b, a, ctx) {
    const { page } = b;
    const add = page.getByRole("button", { name: "New contact", exact: true });
    await b.open("/contacts/all", () => add.waitFor({ timeout: T }));
    await add.click({ timeout: T });
    const [first, ...rest] = a.params.name.split(" ");
    await page.getByLabel("First name").fill(first);
    await page.getByLabel("Last name").fill(rest.join(" "));
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await settle(page, 3000);
    const c = ctx.client(a.persona);
    const q = await jmap1(c, USING.contacts, "ContactCard/query", { accountId: a.persona });
    const got = await jmap1(c, USING.contacts, "ContactCard/get", { accountId: a.persona, ids: q.ids ?? [], properties: ["id", "name"] });
    const card = (got.list ?? []).filter((x) => (x.name?.full ?? "").includes(rest.join(" ") || first)).pop();
    if (!card) throw new Error("contact saved in the browser is not on the server");
    return { ids: { cardId: card.id }, extra: { name: a.params.name }, note: "name only; email and phone are not typed in the browser" };
  },

  async "drive.upload"(b, a, ctx) {
    const folder = need(ctx, a.params.folder).ids.path;
    const { page } = b;
    await openDriveFolder(b, ctx, folder);
    const bytes = Math.min(a.params.bytes, 20 * 1024 * 1024);
    await page.locator('input[type="file"][aria-label="Upload files"]').setInputFiles({ name: a.params.name, mimeType: "application/octet-stream", buffer: fileBytes(a.params.name, bytes) });
    // Files over the offline limit ask whether to keep a copy on this device first.
    const keep = page.getByRole("dialog", { name: "Keep this file on this device?" });
    if (await keep.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
      ctx.friction?.({ what: "Every upload over 8 MB first asks whether to keep the file on this device", workaround: "answer the dialog before the upload starts", source: "detected" });
      await keep.getByRole("button", { name: "Upload", exact: true }).click();
    }
    await b.wait("upload finished", () => waitForServerFile(ctx, a.persona, `${folder}/${a.params.name}`, bytes));
    return { ids: { path: `${folder}/${a.params.name}` }, extra: { bytes, size: a.params.size }, note: bytes < a.params.bytes ? `browser upload capped at ${bytes} bytes` : null };
  },

  async "meet.call"(b, a, ctx) {
    const { page } = b;
    const room = roomCode();
    await ctx.client(a.persona).post("/api/v1/meetings/rooms", { room, ownerPrincipal: `u:${a.persona}` });
    await page.goto(`/meet/meetings/${room}`);
    const exit = (p) => p.getByRole("button", { name: /^(Leave|End)( call)?$/ }).first();
    // The room's owner may be joined straight away; otherwise start the call from the header.
    if (!(await exit(page).waitFor({ timeout: 8000 }).then(() => true, () => false))) {
      await page.locator(".meet-workspace__header-actions").getByRole("button", { name: "Meet", exact: true }).click({ timeout: T });
      await exit(page).waitFor({ timeout: T });
    }
    const guest = await ctx.guestBrowser();
    try {
      await guest.page.goto(`/meet/meetings/${room}`);
      await guest.page.getByLabel("Your name").fill(a.params.guest);
      await guest.page.getByRole("button", { name: "Knock to join" }).click({ timeout: T });
      await b.wait("guest admitted", async () => {
        await page.getByRole("region", { name: /waiting in the lobby/ }).getByRole("button", { name: /^Admit / }).first().click({ timeout: T });
        await exit(guest.page).waitFor({ timeout: T });
      });
      await settle(page, 15000);
      await exit(guest.page).click();
    } finally {
      await guest.close();
    }
    await exit(page).click().catch(() => {});
    return { note: `call with guest ${a.params.guest}` };
  },
};

/** Opens Drive and double-clicks down to a folder, as a person would. */
async function openDriveFolder(b, ctx, folder) {
  const { page } = b;
  await b.open("/drive", () => online(page));
  for (const name of folder.split("/").filter(Boolean).slice(1)) {
    const team = ctx.world.teams.find((t) => t.id === name);
    const row = page.getByRole("button", { name: team?.name ?? name, exact: true }).or(page.getByRole("button", { name, exact: true }));
    await row.first().dblclick({ timeout: T });
    await settle(page, 1200);
  }
}

/** Opens the task, picks the colleague in the Assignee picker and waits for the server to have them. */
async function assignInBrowser(b, ctx, a, taskId) {
  const { page } = b;
  const mate = ctx.world.persona(a.params.assignee);
  // Titles repeat in a project list: open the row of the task just created, by its id.
  await page.locator(`.tasks-list-row [data-list-item-id="${taskId}"]`).first().click({ timeout: T });
  const detail = page.locator(".tasks-detail-view");
  await detail.getByRole("textbox", { name: "Task name" }).waitFor({ timeout: T });
  await detail.getByRole("button", { name: /^Assignee:/ }).click();
  const picker = page.getByRole("listbox", { name: "Assignee" });
  await picker.waitFor({ timeout: T });
  const option = picker.getByRole("option", { name: new RegExp(mate.displayName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first();
  // The listbox renders before the list members have loaded, so wait for the option.
  if (!(await option.waitFor({ timeout: T }).then(() => true, () => false))) {
    await page.keyboard.press("Escape");
    throw new Error(`${mate.displayName} is not in the Assignee picker of a project task`);
  }
  await option.click();
  await page.keyboard.press("Escape");
  const c = ctx.client(a.persona);
  const email = ctx.world.email(mate.id).toLowerCase();
  const assigned = await b.wait("assignee on the server", () =>
    pollFor(async () => {
      const task = await getTask(c, a.persona, taskId, ["participants"]).catch(() => null);
      return Object.entries(task?.participants ?? {}).some(([k, p]) => k !== "org" && (k === `u:${mate.id}` || String(p?.email ?? "").toLowerCase() === email));
    }, 30000),
  );
  if (!assigned) throw new Error("the assignee picked in the browser is not on the server after 30 s");
}

async function openDoc(b, path) {
  await b.open(`/docs?file=${encodeURIComponent(path.replace(/^\//, ""))}`, async () => {
    await b.page.locator(".ProseMirror").first().waitFor({ timeout: T });
    await online(b.page);
  });
}

async function waitSaved(b, page) {
  await settle(page, 1500);
  await b.wait("doc saved", () =>
    page.getByRole("status", { name: "Unsaved changes" }).waitFor({ state: "hidden", timeout: 45000 }).catch(() => {
      throw new Error("Docs still shows 'Unsaved changes' after 45 s");
    }),
  );
}

async function expectDocContains(ctx, persona, path, text) {
  for (let i = 0; i < 10; i += 1) {
    const res = await ctx.client(persona).request("GET", `/api/v1/files/content?path=${encodeURIComponent(path)}`, { headers: { accept: "*/*" } });
    if (res.ok && res.text.includes(text.slice(0, 30))) return;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`text typed in Docs is not in the saved file after 30 s: "${text.slice(0, 40)}"`);
}

/** Upload finished: the file is listed on the server with the full size. */
async function waitForServerFile(ctx, persona, path, bytes, timeoutMs = 180000) {
  const dir = path.slice(0, path.lastIndexOf("/"));
  const name = path.slice(path.lastIndexOf("/") + 1);
  const until = Date.now() + timeoutMs;
  let last = "not listed";
  while (Date.now() < until) {
    const res = await ctx.client(persona).request("GET", `/api/v1/files/children?path=${encodeURIComponent(dir)}`);
    const f = res.ok ? (res.json?.list ?? []).find((x) => x.name === name) : null;
    if (f && f.size === bytes) return;
    last = f ? `listed with ${f.size} of ${bytes} bytes` : res.ok ? "not listed" : `HTTP ${res.status}`;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`uploaded in the browser, but after ${timeoutMs / 1000} s the server has it ${last}`);
}

/** Ids of the notes already listed under this title in the notebook, or null when the list can't be read. */
async function listedNoteIds(ctx, persona, title) {
  const notes = await generalNotes(ctx.client(persona));
  if (!notes) return null;
  return new Set(notes.filter((n) => n.title === title).map((n) => n.id));
}

/** One note as Note/get has it, or null when the caller cannot see it. */
async function readNote(c, noteId) {
  return (await jmap1(c, USING.notes, "Note/get", { accountId: c.username, ids: [noteId] })).list?.[0] ?? null;
}

/** The notes in General (Note/query + Note/get in one request), or null when they can't be read. */
async function generalNotes(c) {
  try {
    const responses = await jmap(c, USING.notes, [
      ["Note/query", { accountId: c.username, filter: { inNotebook: "notes-general" } }, "q"],
      ["Note/get", { accountId: c.username, "#ids": { resultOf: "q", name: "Note/query", path: "/ids" }, properties: ["id", "title", "updatedAt"] }, "g"],
    ]);
    return responses.find(([name]) => name === "Note/get")?.[1]?.list ?? [];
  } catch {
    return null;
  }
}

/**
 * The note just created in the browser, on the server. The open note's id is the last segment of the Notes
 * route; Safari can still show the list URL for a moment, so read the id from the page each try and, without
 * one, look the title up in the notebook the note went to. A list hit counts only when its id was not listed
 * before the click (`before`); without that snapshot only the route id is used.
 */
async function findNote(ctx, persona, title, page, before) {
  const c = ctx.client(persona);
  // Corpus titles repeat across nights: a title match counts only for a note saved during this action.
  const since = new Date(Date.now() - 120000).toISOString().slice(0, 19);
  for (let i = 0; i < 10; i += 1) {
    const id = decodeURIComponent(new URL(page.url()).pathname.split("/").filter(Boolean).pop() ?? "");
    if (id && id !== "notes" && id !== "all") {
      const note = await readNote(c, id).catch(() => null);
      if (note && (note.title ?? "") === title) return note;
    } else if (before) {
      const hit = ((await generalNotes(c)) ?? []).filter((n) => n.title === title && !before.has(n.id) && String(n.updatedAt ?? "") >= since).sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)))[0];
      if (hit) return hit;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}

export { T, settle, online, typeAtEnd, openDoc, openDriveFolder, waitSaved, expectDocContains, waitForServerFile };
