import { useCallback } from "react";
import { Tag as TagIcon } from "lucide-react";
import type { QueueMutation } from "@/hooks/use-queued-mutation";
import type { DriveFile } from "@/lib/files/drive-models";
import type { DriveAPIOperations } from "@/lib/files/drive-types";
import { invertTagDelta, tagsAfterDelta, type TagDelta } from "@/lib/tags/tag-delta";
import { revertTagWrites, sendTagWrites } from "@/lib/tags/tag-writes";

type UseTagChangesArgs = {
  setTags?: DriveAPIOperations["setTags"];
  setTagsBulk?: DriveAPIOperations["setTagsBulk"];
  /** The app's undo queue (Drive's list, Docs' actions): each change is a toast with Undo. */
  queueMutation?: QueueMutation;
  /** The API path of a row. */
  pathOf: (row: DriveFile) => string;
  /**
   * Shows new tags on the rows at once (the app's own list state); returns what takes them back.
   * The write runs after this, so the chips follow the click.
   */
  show: (tagsById: ReadonlyMap<string, readonly string[]>) => () => void;
  /** Shown when a change fails and there is no queue to show it. */
  showError: (message: string) => void;
};

/**
 * The one way Drive, Docs and Sheets change tags (#2402): a delta on one item or a selection.
 * The chips follow at once, the write goes through the app's undo queue (a toast with Undo
 * that takes back exactly the items that landed), and the returned promise settles when the
 * write has run, for a dialog's Saving tag. The apps differ only in how a row is found
 * (`pathOf`) and how their list shows tags (`show`).
 */
export function useTagChanges({
  setTags,
  setTagsBulk,
  queueMutation,
  pathOf,
  show,
  showError,
}: UseTagChangesArgs) {
  return useCallback(
    (rows: readonly DriveFile[], delta: TagDelta): Promise<void> => {
      const targets = rows.filter((row) => row.apiPath);
      if (!setTags || targets.length === 0) return Promise.resolve();
      const ops = { setTags, setTagsBulk };
      const writes = targets.map((row) => ({
        path: pathOf(row),
        nodeId: row.nodeId,
        undoDelta: invertTagDelta(row.tags, tagsAfterDelta(row.tags, delta)),
      }));
      const restore = show(
        new Map(targets.map((row) => [row.id, tagsAfterDelta(row.tags, delta)])),
      );

      if (!queueMutation) {
        return sendTagWrites(ops, writes, delta, undefined, () => undefined).catch((error) => {
          restore();
          showError(error instanceof Error ? error.message : String(error));
          throw error;
        });
      }
      let settle: { ok: () => void; fail: (error: unknown) => void } = { ok() {}, fail() {} };
      const settled = new Promise<void>((ok, fail) => {
        settle = { ok, fail };
      });
      settled.catch(() => undefined);
      queueMutation({
        key: `tags:${targets.map((row) => row.id).join(",")}`,
        toastMessage:
          targets.length === 1 ? "Tags updated" : `Tags updated on ${targets.length} items`,
        icon: <TagIcon className="size-4" />,
        execute: async (signal, markCompleted) => {
          try {
            await sendTagWrites(ops, writes, delta, signal, markCompleted);
            settle.ok();
          } catch (error) {
            settle.fail(error);
            throw error;
          }
        },
        revert: (completed) => revertTagWrites(ops, writes, completed),
        // Undo, and a failed write, put the old tags back on screen.
        undo: restore,
        undoToastMessage: "Tag change undone.",
      });
      return settled;
    },
    [pathOf, queueMutation, setTags, setTagsBulk, show, showError],
  );
}
