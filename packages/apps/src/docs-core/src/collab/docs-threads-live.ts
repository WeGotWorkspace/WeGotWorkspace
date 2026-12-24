import { wgwFetch, wgwReadJson } from "@/lib/api/wgw/http";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { documentWakeTargets } from "@/lib/live/wake/wake-targets";
import { readWgwChangesPage, readWgwListFeed } from "@/lib/live/wgw-feed-request";
import { docsThreadsErrorFactory, docsThreadsRequestError } from "./docs-threads-errors";
import type {
  DocsFileThread,
  DocsFileThreadChanges,
  DocsFileThreadCreate,
  DocsFileThreadPatch,
  DocsThreadsClient,
} from "./docs-threads-types";
import { threadsQuery } from "./docs-threads-types";

async function readThread(res: Response): Promise<DocsFileThread> {
  if (!res.ok) throw await docsThreadsRequestError(res, "Docs threads request");
  return (await wgwReadJson(res)) as DocsFileThread;
}

/** A thread write: wake the document's room and its folder's Team or Project room (#2983). */
async function readThreadAndWake(path: string, res: Response): Promise<DocsFileThread> {
  const thread = await readThread(res);
  wakeAfterWrite(documentWakeTargets(path));
  return thread;
}

export function createDocsThreadsLiveClient(): DocsThreadsClient {
  return {
    list(path) {
      return readWgwListFeed<DocsFileThread>(
        `/files/threads?${threadsQuery(path)}`,
        "GET /files/threads",
        docsThreadsErrorFactory,
      );
    },
    async create(path, input: DocsFileThreadCreate) {
      return readThreadAndWake(
        path,
        await wgwFetch(`/files/threads?${threadsQuery(path)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }),
      );
    },
    async reply(path, threadId, input) {
      return readThreadAndWake(
        path,
        await wgwFetch(
          `/files/threads/${encodeURIComponent(threadId)}/replies?${threadsQuery(path)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        ),
      );
    },
    async react(path, threadId, emoji) {
      return readThreadAndWake(
        path,
        await wgwFetch(
          `/files/threads/${encodeURIComponent(threadId)}/reactions?${threadsQuery(path)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ emoji }),
          },
        ),
      );
    },
    async patch(path, threadId, patch: DocsFileThreadPatch) {
      return readThreadAndWake(
        path,
        await wgwFetch(`/files/threads/${encodeURIComponent(threadId)}?${threadsQuery(path)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        }),
      );
    },
    changes(path, since) {
      return readWgwChangesPage<DocsFileThreadChanges>(
        `/files/threads/changes?${threadsQuery(path)}`,
        since,
        "GET /files/threads/changes",
        docsThreadsErrorFactory,
      );
    },
  };
}
