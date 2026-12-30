import { expect, type Page, type Request, type Response } from "./live-test";
import { api, chatMessageId, OWNER } from "./live-matrix";

/**
 * Comments and threads in e2e go over JMAP (`urn:wgw:jmap:threads`, #3224): one
 * ThreadEntry model for Docs files (`subjectType: "file"`, the Drive path) and
 * tasks (`subjectType: "task"`, the task id). The seeding calls stand in for
 * another client; the request matchers let a spec find the app's thread calls
 * among its other `POST /api/v1/jmap` requests.
 */
const USING = ["urn:ietf:params:jmap:core", "urn:wgw:jmap:threads"];

export type ThreadSubjectType = "file" | "task";

export type JmapInvocation = [string, Record<string, unknown>, string];

export type ThreadEntry = {
  id: string;
  subjectType: ThreadSubjectType;
  subjectId: string;
  kind: string | null;
  parentId: string | null;
  author: { username: string; displayName: string };
  body: string | null;
  reactions: { emoji: string; authors: string[] }[];
  changeId: string | null;
  anchorText: string | null;
  resolved: boolean | null;
  archived: boolean | null;
};

/** Sends one JMAP request as `user`; throws on an HTTP or method error. */
export async function threadsJmap(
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

/**
 * Posts one entry with ThreadEntry/set as `user`: a Docs comment (`kind`, `anchorText`),
 * a reply (`parentId`) or a task comment. Returns the stored entry; throws when refused.
 */
export async function postThreadEntry(
  subjectType: ThreadSubjectType,
  subjectId: string,
  fields: Record<string, unknown>,
  user = OWNER,
): Promise<ThreadEntry> {
  const id = chatMessageId();
  const [[, result]] = await threadsJmap(
    [
      [
        "ThreadEntry/set",
        { accountId: user, create: { [id]: { subjectType, subjectId, ...fields } } },
        "s",
      ],
    ],
    user,
  );
  const refused = (result.notCreated as Record<string, unknown> | null)?.[id];
  if (refused) throw new Error(`ThreadEntry/set create as ${user}: ${JSON.stringify(refused)}`);
  return (result.created as Record<string, ThreadEntry>)[id]!;
}

/** Updates one entry (`body`, `toggleReaction`, or a Docs root's `resolved`/`archived`); throws when refused. */
export async function updateThreadEntry(
  entryId: string,
  patch: Record<string, unknown>,
  user = OWNER,
): Promise<void> {
  const [[, result]] = await threadsJmap(
    [["ThreadEntry/set", { accountId: user, update: { [entryId]: patch } }, "s"]],
    user,
  );
  const refused = (result.notUpdated as Record<string, unknown> | null)?.[entryId];
  if (refused) throw new Error(`ThreadEntry/set update as ${user}: ${JSON.stringify(refused)}`);
}

/** Every entry of one subject's thread, in thread order (ThreadEntry/query + /get). */
export async function threadEntries(
  subjectType: ThreadSubjectType,
  subjectId: string,
  user = OWNER,
): Promise<ThreadEntry[]> {
  const responses = await threadsJmap(
    [
      ["ThreadEntry/query", { accountId: user, filter: { subjectType, subjectId } }, "q"],
      [
        "ThreadEntry/get",
        { accountId: user, "#ids": { resultOf: "q", name: "ThreadEntry/query", path: "/ids" } },
        "g",
      ],
    ],
    user,
  );
  return (responses.find(([, , callId]) => callId === "g")![1].list ?? []) as ThreadEntry[];
}

// --- Matching the app's requests ------------------------------------------------------------------

/** The method calls of a `POST /api/v1/jmap` request; empty for any other request. */
export function jmapCalls(request: Request): JmapInvocation[] {
  if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/v1/jmap") return [];
  try {
    return (
      (JSON.parse(request.postData() ?? "{}") as { methodCalls?: JmapInvocation[] }).methodCalls ??
      []
    );
  } catch {
    return [];
  }
}

/** The arguments of the first call named `method` in a JMAP request, or null. */
export function jmapCall(request: Request, method: string): Record<string, unknown> | null {
  return jmapCalls(request).find(([name]) => name === method)?.[1] ?? null;
}

/** Subject ids compare without leading slashes: a Drive path may come as `/users/…` or `users/…`. */
function sameSubject(a: string | undefined, b: string): boolean {
  return a !== undefined && a.replace(/^\/+/, "") === b.replace(/^\/+/, "");
}

/** The subject id a ThreadEntry/query or /queryChanges call filters on. */
function filterSubject(args: Record<string, unknown> | null): string | undefined {
  return (args?.filter as { subjectId?: string } | undefined)?.subjectId;
}

/** True when a JMAP request calls `method` for the subject `subjectId` (any subject when omitted). */
export function callsThreadMethod(request: Request, method: string, subjectId?: string): boolean {
  const args = jmapCall(request, method);
  if (!args) return false;
  if (subjectId === undefined) return true;
  const filtered = filterSubject(args);
  if (filtered !== undefined) return sameSubject(filtered, subjectId);
  const create = Object.values((args.create ?? {}) as Record<string, { subjectId?: string }>);
  return create.length === 0 || create.some((entry) => sameSubject(entry.subjectId, subjectId));
}

/** True when a JMAP request writes thread entries (ThreadEntry/set). */
export function writesThreads(request: Request): boolean {
  return jmapCall(request, "ThreadEntry/set") !== null;
}

/**
 * True when a JMAP request queries a subject's whole thread: a ThreadEntry/query without
 * `rootId`. That is the list an open document or task panel loads, or a fresh start of its
 * sync (the query state alone, without a ThreadEntry/get). A write's follow-up read of one
 * Docs thread carries `rootId`.
 */
export function queriesThread(request: Request, subjectId?: string): boolean {
  const args = jmapCall(request, "ThreadEntry/query");
  const filter = args?.filter as { subjectId?: string; rootId?: string } | undefined;
  if (!filter || filter.rootId !== undefined) return false;
  return subjectId === undefined || sameSubject(filter.subjectId, subjectId);
}

/** True when a JMAP request lists a subject's whole thread: ThreadEntry/query without `rootId`, and /get. */
export function listsThread(request: Request, subjectId?: string): boolean {
  return queriesThread(request, subjectId) && jmapCall(request, "ThreadEntry/get") !== null;
}

/** The response of the call named `method` in a JMAP response body, or the method error in its place. */
export function jmapResponseFor(
  body: unknown,
  request: Request,
  method: string,
): { name: string; args: Record<string, unknown> } | null {
  const callId = jmapCalls(request).find(([name]) => name === method)?.[2];
  const responses = (body as { methodResponses?: JmapInvocation[] } | null)?.methodResponses ?? [];
  const hit = responses.find(([, , id]) => id === callId);
  return hit ? { name: hit[0], args: hit[1] } : null;
}

/** True when a JMAP request creates an entry on a `subjectType` subject (with `reply`, a Docs reply). */
function createsEntry(request: Request, subjectType: ThreadSubjectType, reply: boolean): boolean {
  const create = jmapCall(request, "ThreadEntry/set")?.create as
    Record<string, { subjectType?: string; parentId?: string | null }> | undefined;
  return Object.values(create ?? {}).some(
    (entry) => entry.subjectType === subjectType && (!reply || Boolean(entry.parentId)),
  );
}

/** The app's next ThreadEntry/set that creates a comment (with `reply`, a reply) on a `subjectType` subject. */
export function waitForThreadCreate(
  page: Page,
  subjectType: ThreadSubjectType,
  reply = false,
): Promise<Response> {
  return page.waitForResponse((response) => createsEntry(response.request(), subjectType, reply));
}

/** Asserts that a ThreadEntry/set response created every entry it was asked to. */
export async function expectThreadCreated(response: Response): Promise<void> {
  expect(response.status()).toBeLessThan(300);
  const answer = jmapResponseFor(await response.json(), response.request(), "ThreadEntry/set");
  expect(answer?.name, JSON.stringify(answer?.args)).toBe("ThreadEntry/set");
  expect(Object.keys((answer!.args.notCreated as Record<string, unknown> | null) ?? {})).toEqual(
    [],
  );
}
