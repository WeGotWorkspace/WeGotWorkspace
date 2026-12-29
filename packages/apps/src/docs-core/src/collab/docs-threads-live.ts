import { threadSetError, withThreads } from "@/lib/api/wgw/threads-jmap";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { documentWakeTargets } from "@/lib/live/wake/wake-targets";
import type {
  JmapThreadEntryPage,
  JmapThreadEntrySetArgs,
  JmapThreadsClient,
} from "@/lib/jmap-client/threads/JmapThreadsClient";
import type {
  JmapThreadEntry,
  JmapThreadEntryCreate,
  JmapThreadEntryFilter,
} from "@/lib/jmap-client/threads/types";
import { DOCS_THREAD_SUBJECT, docsFileThreadsFromEntries } from "./docs-threads-entries";
import { DocsThreadsRequestError, docsThreadsError } from "./docs-threads-errors";
import type {
  DocsFileThread,
  DocsFileThreadChanges,
  DocsFileThreadCreate,
  DocsThreadsClient,
} from "./docs-threads-types";

/** Entries per ThreadEntry/query window of a document's threads. */
const DOCS_THREADS_PAGE_SIZE = 200;

function docsFilter(path: string, rootId?: string): JmapThreadEntryFilter {
  return { subjectType: DOCS_THREAD_SUBJECT, subjectId: path, ...(rootId ? { rootId } : {}) };
}

/** Every entry of a document's threads, window by window. */
/** Every entry `filter` matches: `first`, then the windows after it, until `total` is read. */
async function completeEntries(
  threads: JmapThreadsClient,
  filter: JmapThreadEntryFilter,
  first: JmapThreadEntryPage,
): Promise<JmapThreadEntry[]> {
  const entries: JmapThreadEntry[] = [];
  let page = first;
  for (;;) {
    entries.push(...page.entries);
    const { ids, position, total } = page.query;
    if (ids.length === 0 || position + ids.length >= (total ?? 0)) return entries;
    page = await threads.page(filter, {
      anchor: ids[ids.length - 1],
      limit: DOCS_THREADS_PAGE_SIZE,
    });
  }
}

/** Every entry `filter` matches, read in windows of DOCS_THREADS_PAGE_SIZE. */
async function allEntries(
  threads: JmapThreadsClient,
  filter: JmapThreadEntryFilter,
): Promise<JmapThreadEntry[]> {
  const first = await threads.page(filter, { limit: DOCS_THREADS_PAGE_SIZE });
  return completeEntries(threads, filter, first);
}

function threadOf(entries: readonly JmapThreadEntry[], rootId: string): DocsFileThread | null {
  return docsFileThreadsFromEntries(entries).find((thread) => thread.id === rootId) ?? null;
}

function createProps(path: string, input: DocsFileThreadCreate): JmapThreadEntryCreate {
  const { id: _id, changeId, anchorText, anchorFrom, anchorTo, anchorOccurrence, ...rest } = input;
  return {
    ...docsFilter(path),
    ...rest,
    ...(changeId ? { changeId } : {}),
    ...(anchorText !== undefined ? { anchorText } : {}),
    ...(anchorFrom !== undefined ? { anchorFrom } : {}),
    ...(anchorTo !== undefined ? { anchorTo } : {}),
    ...(anchorOccurrence !== undefined ? { anchorOccurrence } : {}),
  };
}

/**
 * One write to one entry, and the whole thread it belongs to read in the same request. `key` is
 * the creation id (create) or the entry id (update). The thread read is `rootId`'s; when the
 * write answers another root (a suggestion create that lands on the existing root for its
 * change id, or a patch by change id), that root is read in a second request.
 */
async function writeThread(
  path: string,
  args: JmapThreadEntrySetArgs,
  key: string,
  rootId: string,
): Promise<DocsFileThread> {
  const thread = await withThreads(docsThreadsError, async (threads) => {
    const { set, read } = await threads.set(args, { filter: docsFilter(path, rootId) });
    const phase = args.create ? "create" : "update";
    const refused = phase === "create" ? set.notCreated?.[key] : set.notUpdated?.[key];
    if (refused) throw threadSetError(`ThreadEntry/set ${phase}`, refused, docsThreadsError);
    const entry = phase === "create" ? set.created?.[key] : set.updated?.[key];
    const writtenRoot = entry?.id ? (entry.parentId ?? entry.id) : rootId;
    // The server caps a query page at maxObjectsInGet; a longer thread is read to its end.
    if (writtenRoot === rootId && read) {
      return threadOf(await completeEntries(threads, docsFilter(path, rootId), read), rootId);
    }
    return threadOf(await allEntries(threads, docsFilter(path, writtenRoot)), writtenRoot);
  });
  if (!thread) {
    throw new DocsThreadsRequestError("ThreadEntry/set: the thread is gone", 404, "not_found");
  }
  // A thread write: wake the document's room and its folder's Team or Project room (#2983).
  wakeAfterWrite(documentWakeTargets(path));
  return thread;
}

/** Docs and Sheets comment threads over JMAP `ThreadEntry` (#3224), subject `file` + path. */
export function createDocsThreadsLiveClient(): DocsThreadsClient {
  return {
    async list(path) {
      const entries = await withThreads(docsThreadsError, (threads) =>
        allEntries(threads, docsFilter(path)),
      );
      return docsFileThreadsFromEntries(entries);
    },
    create(path, input) {
      // The client ULID is the creation id and so the root id, unless a suggestion's change id
      // already has a root.
      return writeThread(
        path,
        { create: { [input.id]: createProps(path, input) } },
        input.id,
        input.id,
      );
    },
    reply(path, threadId, input) {
      return writeThread(
        path,
        {
          create: {
            [input.id]: { ...docsFilter(path), parentId: threadId, body: input.body },
          },
        },
        input.id,
        threadId,
      );
    },
    react(path, threadId, emoji) {
      return writeThread(
        path,
        { update: { [threadId]: { toggleReaction: emoji } } },
        threadId,
        threadId,
      );
    },
    patch(path, threadId, patch) {
      return writeThread(path, { update: { [threadId]: patch } }, threadId, threadId);
    },
    async changes(path, since): Promise<DocsFileThreadChanges> {
      return withThreads(docsThreadsError, async (threads) => {
        if (!since) {
          const state = await threads.queryState(docsFilter(path));
          return {
            oldState: state,
            newState: state,
            created: [],
            updated: [],
            destroyed: [],
            hasMoreChanges: false,
          };
        }
        const changes = await threads.queryChanges(docsFilter(path), since);
        // queryChanges lists every changed id in `removed`, and those still there in `added`.
        const updated = changes.added.map((item) => item.id);
        const present = new Set(updated);
        return {
          oldState: changes.oldQueryState,
          newState: changes.newQueryState,
          created: [],
          updated,
          destroyed: changes.removed.filter((id) => !present.has(id)),
          hasMoreChanges: false,
        };
      });
    },
  };
}
