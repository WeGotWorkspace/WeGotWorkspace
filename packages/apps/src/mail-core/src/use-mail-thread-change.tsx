import { useCallback, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { MailThread, MailThreadPatch } from "@/lib/models/mail-types";
import { baseThreadIds } from "@/mail-core/src/mail-list-model";
import { applyThreadPatch, inversePatch, undoThreadPatch } from "@/mail-core/src/mail-thread-utils";
import type { MailListState } from "@/mail-core/src/use-mail-list";
import type { MailShellState } from "@/mail-core/src/use-mail-shell";

type Change = { before: MailThread; patch: MailThreadPatch };

/** A patch builder: what to change on one conversation, or null to leave it alone. */
export type MailPatchBuilder = (thread: MailThread) => MailThreadPatch | null;

export type MailApplyChange = (
  rowIds: string[],
  build: MailPatchBuilder,
  kind: string,
  toastMessage: string,
  icon?: ReactNode,
) => void;

/**
 * How every thread-level action runs: apply at once, write to the backend through the undo
 * queue, and take it back from the toast. Permanent deletes are irreversible once written.
 */
export function useMailThreadChange({
  shell,
  list,
}: {
  shell: MailShellState;
  list: MailListState;
}) {
  const { L, operations, threads, setThreads } = shell;
  const { queueMutation } = list;

  const applyChange: MailApplyChange = useCallback(
    (
      rowIds: string[],
      build: (thread: MailThread) => MailThreadPatch | null,
      kind: string,
      toastMessage: string,
      icon?: ReactNode,
    ) => {
      const ids = baseThreadIds(rowIds);
      const changes: Change[] = [];
      for (const id of ids) {
        const before = threads.find((thread) => thread.id === id);
        const patch = before ? build(before) : null;
        if (before && patch) changes.push({ before, patch });
      }
      if (changes.length === 0) return;
      const byId = new Map(changes.map((change) => [change.before.id, change]));
      setThreads((prev) =>
        prev.map((thread) => {
          const change = byId.get(thread.id);
          return change ? applyThreadPatch(thread, change.patch) : thread;
        }),
      );
      queueMutation({
        key: `mail:${kind}:${changes.map((change) => change.before.id).join(",")}`,
        toastMessage,
        icon,
        execute: async () => {
          for (const { before, patch } of changes) {
            await operations?.updateThreads?.([before.id], patch);
          }
        },
        revert: async () => {
          for (const { before, patch } of changes) {
            await operations?.updateThreads?.([before.id], inversePatch(before, patch));
          }
        },
        undo: () =>
          setThreads((prev) =>
            prev.map((thread) => {
              const change = byId.get(thread.id);
              return change ? undoThreadPatch(thread, change.before, change.patch) : thread;
            }),
          ),
        undoToastMessage: L.toastUndone,
      });
    },
    [L.toastUndone, operations, queueMutation, setThreads, threads],
  );

  const removeForever = useCallback(
    (rowIds: string[]) => {
      const ids = baseThreadIds(rowIds);
      const removed = threads.filter((thread) => baseThreadIds(ids).includes(thread.id));
      if (removed.length === 0) return;
      setThreads((prev) => prev.filter((thread) => !ids.includes(thread.id)));
      queueMutation({
        key: `mail:delete:${ids.join(",")}`,
        irreversible: true,
        toastMessage: L.toastDeleted(removed.length),
        icon: <Trash2 className="size-4" />,
        execute: async () => {
          await operations?.deleteThreads?.(removed.map((thread) => thread.id));
        },
        undo: () => setThreads((prev) => [...removed, ...prev]),
        undoToastMessage: L.toastUndone,
      });
    },
    [L, operations, queueMutation, setThreads, threads],
  );

  return { applyChange, removeForever };
}
