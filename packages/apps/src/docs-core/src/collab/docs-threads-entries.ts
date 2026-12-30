import type { JmapThreadEntry } from "@/lib/jmap-client/threads/types";
import type { DocsFileThread, DocsFileThreadAuthor } from "./docs-threads-types";

/** A Docs file is the `file` subject of the JMAP threads model (#3224). */
export const DOCS_THREAD_SUBJECT = "file";

function authorOf(entry: JmapThreadEntry): DocsFileThreadAuthor {
  return { id: entry.author.username, name: entry.author.displayName };
}

function rootThread(entry: JmapThreadEntry): DocsFileThread {
  const author = authorOf(entry);
  return {
    id: entry.id,
    kind: entry.kind === "suggestion" ? "suggestion" : "comment",
    path: entry.subjectId,
    changeId: entry.changeId,
    anchorText: entry.anchorText ?? "",
    anchorFrom: entry.anchorFrom,
    anchorTo: entry.anchorTo,
    anchorOccurrence: entry.anchorOccurrence,
    createdAt: entry.createdAt,
    createdBy: author,
    resolved: entry.resolved ?? false,
    archived: entry.archived ?? false,
    messages: [{ id: entry.id, body: entry.body ?? "", createdAt: entry.createdAt, author }],
    reactions: entry.reactions.map((reaction) => ({
      emoji: reaction.emoji,
      userIds: reaction.authors,
    })),
  };
}

/**
 * Docs threads from `ThreadEntry` objects in thread order (each root, then its replies): the
 * root carries the thread's anchor, state and reactions, and each reply becomes a message. A
 * reply whose root is not in `entries` is left out.
 */
export function docsFileThreadsFromEntries(entries: readonly JmapThreadEntry[]): DocsFileThread[] {
  const threads = new Map<string, DocsFileThread>();
  for (const entry of entries) {
    if (entry.parentId === null) {
      threads.set(entry.id, rootThread(entry));
      continue;
    }
    threads.get(entry.parentId)?.messages.push({
      id: entry.id,
      body: entry.body ?? "",
      createdAt: entry.createdAt,
      author: authorOf(entry),
    });
  }
  return [...threads.values()];
}
