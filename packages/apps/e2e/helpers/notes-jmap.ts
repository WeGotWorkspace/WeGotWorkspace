import type { Request } from "@playwright/test";
import { api, OWNER } from "./live-matrix";

/**
 * Notes over JMAP (`urn:wgw:jmap:notes`) for e2e: the app syncs Notes with
 * Note/set, Notebook/set and Note/changes, so specs seed, read and watch that
 * traffic instead of the deprecated `/notes/items` REST routes. The collab body
 * (`PUT /notes/items/{id}`, `?format=yjs`) stays REST and is not covered here.
 */
const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:notes"];

export type JmapInvocation = [string, Record<string, unknown>, string];

export type JmapNoteRow = {
  id: string;
  notebookId: string;
  title?: string | null;
  body?: string | null;
  categories?: string[];
  status?: string | null;
  archived?: boolean;
  starred?: boolean;
  etag?: string;
};

/** Sends one JMAP request as `user`; throws on an HTTP or method error. */
export async function notesJmap(
  methodCalls: JmapInvocation[],
  user = OWNER,
): Promise<JmapInvocation[]> {
  const res = await api(user, "POST", "/jmap", { using: USING, methodCalls });
  if (res.status !== 200) {
    throw new Error(`JMAP as ${user} failed: ${res.status} ${JSON.stringify(res.json)}`);
  }
  const responses = (res.json as { methodResponses: JmapInvocation[] }).methodResponses;
  const failed = responses.find(([name]) => name === "error");
  if (failed) throw new Error(`JMAP as ${user}: ${JSON.stringify(failed[1])}`);
  return responses;
}

function resultOf(responses: JmapInvocation[], callId: string): Record<string, unknown> {
  const hit = responses.find(([, , id]) => id === callId);
  if (!hit) throw new Error(`No JMAP response for ${callId}`);
  return hit[1];
}

function refusal(result: Record<string, unknown>, key: string, id: string): unknown {
  return (result[key] as Record<string, unknown> | null | undefined)?.[id] ?? null;
}

/** One note as `user` sees it, or null when they cannot (or it is gone). */
export async function readNoteJmap(id: string, user = OWNER): Promise<JmapNoteRow | null> {
  const result = resultOf(
    await notesJmap([["Note/get", { accountId: user, ids: [id] }, "g"]], user),
    "g",
  );
  return ((result.list as JmapNoteRow[]) ?? [])[0] ?? null;
}

/** Every note in one notebook as `user` sees it. */
export async function notesInNotebook(notebookId: string, user = OWNER): Promise<JmapNoteRow[]> {
  const responses = await notesJmap(
    [
      ["Note/query", { accountId: user, filter: { inNotebook: notebookId } }, "q"],
      [
        "Note/get",
        { accountId: user, "#ids": { resultOf: "q", name: "Note/query", path: "/ids" } },
        "g",
      ],
    ],
    user,
  );
  return (resultOf(responses, "g").list as JmapNoteRow[]) ?? [];
}

/** Creates a note with a client UUID; throws when the server refuses it. */
export async function createNoteJmap(
  note: { uid: string; notebookId: string } & Record<string, unknown>,
  user = OWNER,
): Promise<JmapNoteRow> {
  const result = resultOf(
    await notesJmap([["Note/set", { accountId: user, create: { c: note } }, "s"]], user),
    "s",
  );
  const refused = refusal(result, "notCreated", "c");
  if (refused) throw new Error(`create note as ${user}: ${JSON.stringify(refused)}`);
  return (result.created as Record<string, JmapNoteRow>).c!;
}

/**
 * Patches a note as another device would, guarded by `ifMatch` (its etag) when
 * given; returns the refusal, or null when the server took it.
 */
export async function updateNoteJmap(
  id: string,
  patch: Record<string, unknown>,
  ifMatch?: string,
  user = OWNER,
): Promise<Record<string, unknown> | null> {
  const result = resultOf(
    await notesJmap(
      [
        [
          "Note/set",
          {
            accountId: user,
            update: { [id]: patch },
            ...(ifMatch ? { "wgw:ifMatch": { [id]: ifMatch } } : {}),
          },
          "s",
        ],
      ],
      user,
    ),
    "s",
  );
  return refusal(result, "notUpdated", id) as Record<string, unknown> | null;
}

/** Deletes a note; a note that is already gone counts as deleted. */
export async function deleteNoteJmap(id: string, user = OWNER): Promise<void> {
  await notesJmap([["Note/set", { accountId: user, destroy: [id] }, "s"]], user);
}

// --- watching the app's traffic ------------------------------------------------------------------

/** The method calls of a JMAP request the page sent, or [] for any other request. */
export function jmapCalls(request: Request): JmapInvocation[] {
  if (request.method() !== "POST" || !/\/api\/v1\/jmap\/?(\?|$)/.test(request.url())) return [];
  try {
    const body = request.postDataJSON() as { methodCalls?: JmapInvocation[] } | null;
    return body?.methodCalls ?? [];
  } catch {
    return [];
  }
}

/** A JMAP request whose Note/set creates a note (any id, or `uid` when given). */
export function isNoteCreate(request: Request, uid?: string): boolean {
  return jmapCalls(request).some(([name, args]) => {
    if (name !== "Note/set" || !args.create) return false;
    if (!uid) return true;
    return Object.values(args.create as Record<string, { uid?: string }>).some(
      (note) => note.uid === uid,
    );
  });
}

/** A JMAP request whose Note/set updates `id` (tags, notebook, star, archive). */
export function isNoteUpdate(request: Request, id?: string): boolean {
  return jmapCalls(request).some(([name, args]) => {
    if (name !== "Note/set" || !args.update) return false;
    return id ? id in (args.update as Record<string, unknown>) : true;
  });
}

/** A JMAP request whose Note/set destroys `id`. */
export function isNoteDestroy(request: Request, id?: string): boolean {
  return jmapCalls(request).some(([name, args]) => {
    if (name !== "Note/set" || !Array.isArray(args.destroy)) return false;
    return id ? (args.destroy as string[]).includes(id) : true;
  });
}

/** A JMAP request that reads or syncs the notebook list. */
export function isNotebookRead(request: Request): boolean {
  return jmapCalls(request).some(
    ([name]) => name === "Notebook/get" || name === "Notebook/changes",
  );
}

/**
 * A request to the deprecated notes CRUD routes: anything under
 * `/notes/items` or `/notes/notebooks` except the collab body of one note
 * (`GET|PUT /notes/items/{id}`, `POST …/updates`, `GET …/archive`).
 */
export function isNotesRestCrud(request: Request): boolean {
  const path = new URL(request.url()).pathname;
  if (path.includes("/api/v1/notes/notebooks")) return true;
  if (!path.includes("/api/v1/notes/items")) return false;
  const rest = path.split("/api/v1/notes/items")[1] ?? "";
  // /notes/items, /notes/items/changes, /notes/items/{id}/star
  if (rest === "" || rest === "/" || rest === "/changes" || rest.endsWith("/star")) return true;
  const method = request.headers()["x-http-method-override"]?.toUpperCase() ?? request.method();
  // A single note: only PATCH and DELETE were CRUD; GET and PUT are the collab body.
  return /^\/[^/]+$/.test(rest) && (method === "PATCH" || method === "DELETE");
}
