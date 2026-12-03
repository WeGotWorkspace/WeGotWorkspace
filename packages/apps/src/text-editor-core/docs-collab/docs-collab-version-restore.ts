import type * as Y from "yjs";
import { getConnectivitySnapshot } from "@/lib/offline/core/browser-online";
import { runRestoreWithEpochGuard } from "@/lib/versions/restore-epoch";
import { VERSION_RESTORE_ORIGIN } from "@/lib/versions/types";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { restoreDocumentToText, restoreWouldChange } from "./docs-collab-identity-restore";
import { markRestoredFrom, pendingRestoredFrom } from "./docs-collab-version-save";

export type VersionRestoreInput = {
  ydoc: Y.Doc;
  versionId: string;
  /** The version's text, as stored. */
  text: string;
  /** Principal id of the person restoring. */
  by: string;
  format: TextEditorContentFormat;
  /** Saves the document now; resolves without saving when a save is already on its way. */
  saveNow: () => Promise<void>;
  /** Re-reads the server state into the document (after `409 epoch_changed`). */
  reread: () => Promise<void>;
  /** True while a save is on its way. */
  saveInFlight: () => boolean;
  isCompacting?: () => boolean;
  now?: () => Date;
  wait?: (ms: number) => Promise<void>;
};

/**
 * `saved`: the restore reached the server. `pending`: offline; it goes with the next save.
 * `unchanged`: the document already holds that version's text; nothing was done.
 */
export type VersionRestoreResult = "saved" | "pending" | "unchanged";

const SAVE_WAIT_MS = 50;
const SAVE_WAIT_TRIES = 200;

/**
 * A version restore in an open editor (spec § Restore in an open editor): one minimal-edit
 * transaction with origin `version-restore` (one undo step for the restorer) that also
 * appends to `collab-restores`, then a save at once with `X-Wgw-Restored-From`, under the
 * epoch guard. Nothing visible: the panel and its toasts call this (chunk D).
 */
export async function restoreVersionInEditor(
  input: VersionRestoreInput,
): Promise<VersionRestoreResult> {
  const { ydoc, versionId, text, format } = input;
  if (!restoreWouldChange(ydoc, text, format)) return "unchanged";
  const wait = input.wait ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let logged = false;
  const apply = () => {
    restoreDocumentToText(ydoc, text, {
      format,
      origin: VERSION_RESTORE_ORIGIN,
      // A recompute after a re-read is the same restore: it is logged once.
      entry: logged
        ? undefined
        : { versionId, by: input.by, at: (input.now?.() ?? new Date()).toISOString() },
    });
    logged = true;
    markRestoredFrom(ydoc, versionId);
  };
  const save = async () => {
    for (let tries = 0; tries < SAVE_WAIT_TRIES; tries += 1) {
      if (pendingRestoredFrom(ydoc) !== versionId || !getConnectivitySnapshot()) return;
      // A save already on its way carries the state from before the restore: wait for it.
      if (input.saveInFlight()) {
        await wait(SAVE_WAIT_MS);
        continue;
      }
      await input.saveNow();
      // Not saved and nothing in flight: the save queue chose not to (held, or unchanged).
      // The header stays pending and goes with the next save.
      if (!input.saveInFlight()) return;
    }
  };
  await runRestoreWithEpochGuard({
    apply,
    save,
    reread: input.reread,
    isCompacting: input.isCompacting,
  });
  return pendingRestoredFrom(ydoc) === versionId ? "pending" : "saved";
}
