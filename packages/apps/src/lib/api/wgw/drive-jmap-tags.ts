import { JmapSetItemError } from "@/lib/jmap-client/core/errors";
import { TagBatchPartialError } from "@/lib/tags/tag-batch-error";
import { driveJmapSession, fetchDriveUser, resolveFileNodeId } from "@/lib/api/wgw/drive-jmap";

/**
 * Adds and removes tags on one file or folder (#2402): a delta, never a full list.
 * Resolves with the tags the node has now.
 */
export async function setFileNodeTags(
  path: string,
  delta: { tagsAdd?: string[]; tagsRemove?: string[] },
  opts: { signal?: AbortSignal } | undefined,
): Promise<string[]> {
  const session = await driveJmapSession();
  const user = await fetchDriveUser(opts);
  const nodeId = await resolveFileNodeId(session, path, user.username, opts?.signal);
  const response = await session.fileNodes.setFileNodes(
    { accountId: session.accountId, update: { [nodeId]: delta } },
    { signal: opts?.signal },
  );
  const tags = response.updated?.[nodeId]?.tags;
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === "string") : [];
}

/** One node of a tag batch: its path, and its FileNode id when the listing already named it. */
export type TagBatchItem = { path: string; nodeId?: string };

const TAG_BATCH_CHUNK = 200;

/**
 * Adds and removes the same tags on many items with one `FileNode/set` per chunk (#2402),
 * not one request per item. Items whose FileNode id the listing named skip the path lookup.
 * Resolves with the tags each item has now, by path.
 */
export async function setFileNodesTags(
  items: readonly TagBatchItem[],
  delta: { tagsAdd?: string[]; tagsRemove?: string[] },
  opts: { signal?: AbortSignal } | undefined,
): Promise<Map<string, string[]>> {
  const session = await driveJmapSession();
  const user = items.some((item) => !item.nodeId) ? await fetchDriveUser(opts) : null;
  const idByPath = new Map<string, string>();
  for (const item of items) {
    idByPath.set(
      item.path,
      item.nodeId ??
        (await resolveFileNodeId(session, item.path, user?.username ?? "", opts?.signal)),
    );
  }
  const result = new Map<string, string[]>();
  const pathById = new Map([...idByPath].map(([path, id]) => [id, path]));
  const ids = [...pathById.keys()];
  const collect = (
    ids: readonly string[],
    updated: Record<string, object | null> | null | undefined,
  ) => {
    for (const id of ids) {
      const tags = (updated?.[id] as { tags?: unknown } | null | undefined)?.tags;
      const path = pathById.get(id);
      if (path && Array.isArray(tags)) {
        result.set(
          path,
          tags.filter((tag): tag is string => typeof tag === "string"),
        );
      }
    }
  };
  for (let start = 0; start < ids.length; start += TAG_BATCH_CHUNK) {
    const chunk = ids.slice(start, start + TAG_BATCH_CHUNK);
    try {
      const response = await session.fileNodes.setFileNodes(
        {
          accountId: session.accountId,
          update: Object.fromEntries(chunk.map((id) => [id, delta])),
        },
        { signal: opts?.signal },
      );
      collect(chunk, response.updated);
    } catch (error) {
      // Some items of the chunk were rejected, the others are applied: say which landed.
      if (error instanceof JmapSetItemError) {
        const partial = error.response as { updated?: Record<string, object | null> };
        collect(chunk, partial?.updated);
        throw new TagBatchPartialError(result, error);
      }
      // An earlier chunk landed: report it, so the caller can take exactly those back.
      if (result.size > 0) throw new TagBatchPartialError(result, error);
      throw error;
    }
  }
  return result;
}
