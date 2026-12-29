import { ulid, uuid } from "../../client/ids.mjs";
import { USING, jmap1, setOk, updateTask } from "../../client/jmap.mjs";

/**
 * Chat, Tasks and Notes executors. Each gets (action, ctx) and returns
 * `{ ids, extra }` for the object it created, or `{ patch: { key, ... } }`
 * for a status change; the dispatcher writes the registry.
 */
/**
 * The product cannot do what the persona tries. `what` is the missing thing
 * in the persona's words, `workaround` what they do instead; `source` is
 * "detected" when the server refused at run time, "actor-workaround" when the
 * gap was known when the actor was written.
 */
export class Unsupported extends Error {
  constructor(what, { workaround = null, source = "actor-workaround" } = {}) {
    super(what);
    this.unsupported = true;
    this.friction = { what, workaround, source };
  }
}

export const need = (ctx, key) => {
  const o = ctx.registry.get(key);
  if (!o?.ids) throw new Error(`unknown object ${key} (not in the registry)`);
  return o;
};

export async function postMessage(c, channelId, body, extra = {}) {
  const id = ulid();
  const msg = await c.post(`/api/v1/chat/channels/${encodeURIComponent(channelId)}/messages`, { id, body, ...extra });
  return { channelId, messageId: msg?.id ?? id };
}

export const collabExecutors = {
  async "chat.post"(a, ctx) {
    const ch = need(ctx, a.params.channel);
    return { ids: await postMessage(ctx.client(a.persona), ch.ids.channelId, a.params.text), extra: { channel: a.params.channel } };
  },

  async "chat.reply"(a, ctx) {
    const parent = need(ctx, a.params.parent);
    const ids = await postMessage(ctx.client(a.persona), parent.ids.channelId, a.params.text, { parentId: parent.ids.messageId });
    return { ids, extra: { channel: parent.channel ?? a.params.channel, parent: a.params.parent } };
  },

  async "chat.mention"(a, ctx) {
    const ch = need(ctx, a.params.channel);
    const who = ctx.world.persona(a.params.mention);
    const body = `@${who.displayName} ${a.params.text}`;
    const ids = await postMessage(ctx.client(a.persona), ch.ids.channelId, body, { mentions: [{ id: who.id, displayName: who.displayName }] });
    ctx.expectNotify({ to: a.params.mention, domain: "chat", action: "mentioned", from: a.persona, n: a.n });
    return { ids, extra: { channel: a.params.channel, mention: a.params.mention } };
  },

  async "chat.dm"(a, ctx) {
    const c = ctx.client(a.persona);
    const dm = await c.post("/api/v1/chat/dms", { principal: a.params.to });
    return { ids: await postMessage(c, dm.id, a.params.text), extra: { to: a.params.to } };
  },

  async "chat.leave"(a, ctx) {
    const ch = need(ctx, a.params.channel);
    const res = await ctx.client(a.persona).request("DELETE", `/api/v1/chat/channels/${encodeURIComponent(ch.ids.channelId)}`);
    if (res.ok) return { note: "left" };
    if (res.status >= 500) throw new Error(`leave channel → HTTP ${res.status}`);
    throw new Unsupported("A project channel cannot be left without leaving the whole Team", { workaround: `muted it instead (server answered HTTP ${res.status})`, source: "detected" });
  },

  async "task.create"(a, ctx) {
    const list = need(ctx, a.params.list);
    const assignee = ctx.world.persona(a.params.assignee);
    const due = new Date(Date.parse(`${ctx.date}T16:00:00Z`) + a.params.dueInDays * 86400000).toISOString().slice(0, 19);
    const created = setOk(
      await jmap1(ctx.client(a.persona), USING.tasks, "Task/set", {
        accountId: a.persona,
        create: {
          t: { "@type": "Task", taskListIds: { [list.ids.listId]: true }, title: a.params.title, due, participants: participantFor(ctx, assignee) },
        },
      }),
      "create task",
    );
    const task = created.created.t;
    return { ids: { taskId: task.id, listId: list.ids.listId }, extra: { status: "open", assignee: a.params.assignee, title: a.params.title } };
  },

  async "task.assign"(a, ctx) {
    const t = need(ctx, a.params.task);
    await updateTask(ctx.client(a.persona), a.persona, t.ids.taskId, { "participants/assignee": participantFor(ctx, ctx.world.persona(a.params.assignee)).assignee });
    return { patch: { key: a.params.task, assignee: a.params.assignee } };
  },

  async "task.comment"(a, ctx) {
    const t = need(ctx, a.params.task);
    const c = ctx.client(a.persona);
    const base = `/api/v1/threads/task/${encodeURIComponent(t.ids.taskId)}/entries`;
    const id = ulid();
    const entry = await c.post(base, { id, body: a.params.text });
    let found = false;
    for (let page = 0, cursor = null; page < 10 && !found; page += 1) {
      const res = (await c.get(cursor ? `${base}?cursor=${encodeURIComponent(cursor)}` : base)) ?? {};
      found = (res.list ?? []).some((e) => e.id === (entry?.id ?? id));
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    if (!found) throw new Error("task comment posted but not in the task thread");
    return { note: "commented in the task thread", extra: { entry: entry?.id ?? id } };
  },

  async "task.complete"(a, ctx) {
    const t = need(ctx, a.params.task);
    await updateTask(ctx.client(a.persona), a.persona, t.ids.taskId, { progress: "completed" });
    return { patch: { key: a.params.task, status: "done" } };
  },

  async "task.archive"(a, ctx) {
    const t = need(ctx, a.params.task);
    await updateTask(ctx.client(a.persona), a.persona, t.ids.taskId, { progress: "cancelled" });
    ctx.friction?.({ what: "Tasks have no archive: closing a project leaves every done task in the list", workaround: "marked cancelled instead", source: "actor-workaround" });
    return { patch: { key: a.params.task, status: "archived" }, note: "Tasks have no archive; marked cancelled" };
  },

  async "note.create"(a, ctx) {
    const uid = uuid();
    const c = ctx.client(a.persona);
    const res = setOk(await jmap1(c, USING.notes, "Note/set", { accountId: c.username, create: { n: { uid, notebookId: "notes-general", title: a.params.title, body: a.params.body } } }), "Note create");
    return { ids: { noteId: res.created?.n?.id ?? uid }, extra: { title: a.params.title } };
  },

  async "note.edit"(a, ctx) {
    const n = need(ctx, a.params.note);
    const c = ctx.client(a.persona);
    const [note] = (await jmap1(c, USING.notes, "Note/get", { accountId: c.username, ids: [n.ids.noteId] })).list ?? [];
    if (!note) throw new Error(`note ${n.ids.noteId} not found`);
    setOk(await jmap1(c, USING.notes, "Note/set", { accountId: c.username, update: { [note.id]: { body: `${note.body ?? ""}\n${a.params.append}` } }, "wgw:ifMatch": { [note.id]: note.etag } }), "Note edit");
    return {};
  },
};

function participantFor(ctx, persona) {
  return { assignee: { "@type": "Participant", name: persona.displayName, email: ctx.world.email(persona.id), roles: { attendee: true }, participationStatus: "needs-action" } };
}
