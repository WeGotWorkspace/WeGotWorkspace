import { UnexpectedApiResponseError } from "@/lib/api/api-error";
import { threadSetError, withThreads, type ThreadsErrorFactory } from "@/lib/api/wgw/threads-jmap";
import type { JmapThreadsClient } from "@/lib/jmap-client/threads/JmapThreadsClient";
import type {
  JmapThreadEntry,
  JmapThreadEntryCreate,
  JmapThreadEntryFilter,
  JmapThreadEntryUpdate,
} from "@/lib/jmap-client/threads/types";
import {
  cachedCollectionAudience,
  cachedItemAudience,
  wakeAfterCollectionWrite,
} from "@/lib/offline/core/collection-check-now";
import {
  ThreadRequestError,
  type ThreadClient,
  type ThreadEntry,
  type ThreadSubjectRef,
} from "@/lib/models/thread-types";

/** Entries per ThreadEntry/query window; the panel pages on with the last id as cursor. */
export const THREAD_PAGE_SIZE = 200;

const threadError: ThreadsErrorFactory = (message, status, code, detail) =>
  new ThreadRequestError(message, status, code, detail);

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

function subjectFilter(subject: ThreadSubjectRef): JmapThreadEntryFilter {
  return { subjectType: subject.type, subjectId: subject.id };
}

/** A JMAP `ThreadEntry` as the panel's entry: without its subject and Docs-only properties. */
export function threadEntryFromJmap(entry: JmapThreadEntry): ThreadEntry {
  return {
    id: entry.id,
    kind: entry.kind === "suggestion" ? "comment" : entry.kind,
    parentId: entry.parentId,
    author: entry.author,
    body: entry.body,
    mentions: entry.mentions,
    reactions: entry.reactions,
    createdAt: entry.createdAt,
    editedAt: entry.editedAt,
    deletedAt: entry.deletedAt,
    activity: entry.activity,
  };
}

function written(entry: Partial<JmapThreadEntry> | null | undefined, where: string): ThreadEntry {
  if (!entry?.id) throw new UnexpectedApiResponseError(`${where} did not return the entry`);
  return threadEntryFromJmap(entry as JmapThreadEntry);
}

/** One ThreadEntry/set update of one entry; answers the entry as it is now. */
function updateEntry(
  threads: JmapThreadsClient,
  entryId: string,
  update: JmapThreadEntryUpdate,
): Promise<ThreadEntry> {
  return threads.set({ update: { [entryId]: update } }).then(({ set }) => {
    const refused = set.notUpdated?.[entryId];
    if (refused) throw threadSetError("ThreadEntry/set update", refused, threadError);
    return written(set.updated?.[entryId], "ThreadEntry/set update");
  });
}

/** The shared thread API (#2173) over JMAP `ThreadEntry` (#3224). */
export const liveThreadClient: ThreadClient = {
  async list(subject, cursor, signal) {
    const page = await withThreads(threadError, (threads) =>
      threads.page(subjectFilter(subject), { anchor: cursor, limit: THREAD_PAGE_SIZE }, signal),
    );
    const { ids, position, total, queryState, canPost } = page.query;
    const more =
      total !== undefined ? position + ids.length < total : ids.length >= THREAD_PAGE_SIZE;
    return {
      list: page.entries.map(threadEntryFromJmap),
      nextCursor: more && ids.length > 0 ? ids[ids.length - 1] : null,
      state: queryState,
      canPost,
    };
  },
  async post(subject, post) {
    const create: JmapThreadEntryCreate = {
      ...subjectFilter(subject),
      body: post.body,
      ...(post.parentId ? { parentId: post.parentId } : {}),
      ...(post.scopeId ? { scopeId: post.scopeId } : {}),
      ...(post.mentions && post.mentions.length > 0 ? { mentions: post.mentions } : {}),
    };
    // The client ULID is the creation id: the server keeps it as the entry id, so a retry is a replay.
    const entry = await withThreads(threadError, async (threads) => {
      const { set } = await threads.set({ create: { [post.id]: create } });
      const refused = set.notCreated?.[post.id];
      if (refused) throw threadSetError("ThreadEntry/set create", refused, threadError);
      return written(set.created?.[post.id], "ThreadEntry/set create");
    });
    wakeAfterThreadWrite(subject, post.scopeId);
    return entry;
  },
  async edit(subject, entryId, body) {
    const entry = await withThreads(threadError, (threads) =>
      updateEntry(threads, entryId, { body }),
    );
    wakeAfterThreadWrite(subject);
    return entry;
  },
  async remove(subject, entryId) {
    // The destroy leaves a tombstone; the get in the same request reads it back.
    const entry = await withThreads(threadError, async (threads) => {
      const { set, read } = await threads.set({ destroy: [entryId] }, { ids: [entryId] });
      const refused = set.notDestroyed?.[entryId];
      if (refused) throw threadSetError("ThreadEntry/set destroy", refused, threadError);
      return written(
        read?.entries.find((item) => item.id === entryId),
        "ThreadEntry/get after destroy",
      );
    });
    wakeAfterThreadWrite(subject);
    return entry;
  },
  async react(subject, entryId, emoji) {
    const entry = await withThreads(threadError, (threads) =>
      updateEntry(threads, entryId, { toggleReaction: emoji }),
    );
    wakeAfterThreadWrite(subject);
    return entry;
  },
  async changes(subject, since, signal) {
    const changes = await withThreads(threadError, (threads) =>
      threads.queryChanges(subjectFilter(subject), since, signal),
    );
    const changed = changes.added.map((item) => item.id);
    const present = new Set(changed);
    return {
      oldState: changes.oldQueryState,
      newState: changes.newQueryState,
      changed,
      removed: changes.removed.filter((id) => !present.has(id)),
      hasMoreChanges: false,
    };
  },
};
