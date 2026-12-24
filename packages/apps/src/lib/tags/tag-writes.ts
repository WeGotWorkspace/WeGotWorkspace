import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { TagBatchPartialError } from "@/lib/tags/tag-batch-error";
import { hasTagDelta, type TagDelta } from "@/lib/tags/tag-delta";

/** One item of a tag change: where it is, and the delta that takes the change back. */
export type TagWrite = { path: string; nodeId?: string; undoDelta: TagDelta };

type TagWriteOperations = {
  setTags: NonNullable<DriveAPIOperations["setTags"]>;
  setTagsBulk?: DriveAPIOperations["setTagsBulk"];
};

/**
 * Sends one tag delta to every item (#2402): one request for a selection, one per item for a
 * single item. A partly rejected batch marks the items that landed, so Undo takes exactly those
 * back, and rethrows.
 */
export async function sendTagWrites(
  ops: TagWriteOperations,
  writes: readonly TagWrite[],
  delta: TagDelta,
  signal: AbortSignal | undefined,
  markCompleted: (path: string) => void,
): Promise<void> {
  if (ops.setTagsBulk && writes.length > 1) {
    try {
      await ops.setTagsBulk(
        { items: writes.map(({ path, nodeId }) => ({ path, nodeId })), ...delta },
        { signal },
      );
    } catch (error) {
      if (error instanceof TagBatchPartialError) {
        for (const path of error.applied.keys()) markCompleted(path);
      }
      throw error;
    }
    for (const write of writes) markCompleted(write.path);
    return;
  }
  for (const write of writes) {
    await ops.setTags({ path: write.path, ...delta }, { signal });
    markCompleted(write.path);
  }
}

/**
 * Takes a tag change back: only the items that landed (`completed`, or all when null), each by
 * its own delta; items with the same inverse go back in one request.
 */
export async function revertTagWrites(
  ops: TagWriteOperations,
  writes: readonly TagWrite[],
  completed: ReadonlySet<string> | null,
): Promise<void> {
  const groups = new Map<string, { delta: TagDelta; items: TagWrite[] }>();
  for (const write of writes) {
    if (completed !== null && !completed.has(write.path)) continue;
    if (!hasTagDelta(write.undoDelta)) continue;
    const key = JSON.stringify(write.undoDelta);
    const group = groups.get(key) ?? { delta: write.undoDelta, items: [] };
    group.items.push(write);
    groups.set(key, group);
  }
  for (const { delta, items } of groups.values()) {
    if (ops.setTagsBulk && items.length > 1) {
      await ops.setTagsBulk({
        items: items.map(({ path, nodeId }) => ({ path, nodeId })),
        ...delta,
      });
    } else {
      for (const write of items) await ops.setTags({ path: write.path, ...delta });
    }
  }
}
