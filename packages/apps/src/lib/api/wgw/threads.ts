import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import {
  cachedCollectionAudience,
  cachedItemAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";
import {
  ThreadRequestError,
  type ThreadChanges,
  type ThreadClient,
  type ThreadEntry,
  type ThreadPage,
  type ThreadSubjectRef,
} from "@/lib/models/thread-types";

/**
 * After a thread write, wake the rooms of the thing the thread is about (#2983): a task's
 * comments wake its list's Team or Project room. The list is the post's scope, or the cached
 * task's list for an edit, removal or reaction.
 */
function wakeAfterThreadWrite(subject: ThreadSubjectRef, scopeId?: string | null): void {
  if (subject.type !== "task") return;
  wakeAfterCollectionWrite([
    scopeId
      ? cachedCollectionAudience("tasks", [scopeId])
      : cachedItemAudience("tasks", subject.id),
  ]);
}

/** The shared thread API (#2173): `/api/v1/threads/{subjectType}/{subjectId}`. */
function base(subject: ThreadSubjectRef): string {
  return `/threads/${encodeURIComponent(subject.type)}/${encodeURIComponent(subject.id)}`;
}

async function request(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const headers = new Headers();
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const res = await wgwFetch(path, {
    method,
    signal,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) {
    let code: string | undefined;
    try {
      const json = (await res.json()) as { code?: unknown };
      if (typeof json.code === "string") code = json.code;
    } catch {
      // The status alone is enough when the body is not JSON.
    }
    throw new ThreadRequestError(`${method} ${path} failed (${res.status})`, res.status, code);
  }
  return wgwReadJson(res);
}

export const liveThreadClient: ThreadClient = {
  async list(subject, cursor, signal) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return (await request(
      `${base(subject)}/entries${query}`,
      "GET",
      undefined,
      signal,
    )) as ThreadPage;
  },
  async post(subject, post) {
    const entry = (await request(`${base(subject)}/entries`, "POST", post)) as ThreadEntry;
    wakeAfterThreadWrite(subject, post.scopeId);
    return entry;
  },
  async edit(subject, entryId, body) {
    const entry = (await request(
      `${base(subject)}/entries/${encodeURIComponent(entryId)}`,
      "PATCH",
      { body },
    )) as ThreadEntry;
    wakeAfterThreadWrite(subject);
    return entry;
  },
  async remove(subject, entryId) {
    const entry = (await request(
      `${base(subject)}/entries/${encodeURIComponent(entryId)}`,
      "DELETE",
    )) as ThreadEntry;
    wakeAfterThreadWrite(subject);
    return entry;
  },
  async react(subject, entryId, emoji) {
    const entry = (await request(
      `${base(subject)}/entries/${encodeURIComponent(entryId)}/reactions`,
      "POST",
      { emoji },
    )) as ThreadEntry;
    wakeAfterThreadWrite(subject);
    return entry;
  },
  async changes(subject, since, signal) {
    return (await request(
      `${base(subject)}/changes?since=${encodeURIComponent(since)}`,
      "GET",
      undefined,
      signal,
    )) as ThreadChanges;
  },
};
