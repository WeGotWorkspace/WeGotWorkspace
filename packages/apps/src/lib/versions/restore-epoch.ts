/**
 * The epoch guard of a restore (spec § Restore in an open editor, Epochs #2446).
 *
 * A restore is an ordinary edit in the current epoch. When the save that carries it is
 * refused with `409 epoch_changed`, this client was on an old epoch: it re-reads the server
 * state, applies the restore again over it (the diff is recomputed against the new live
 * document, so nothing is applied twice), and saves once more. A second refusal is thrown.
 *
 * A restore never runs together with a compaction: `isCompacting` is checked before every
 * apply, and a running compaction makes the restore fail with `RestoreBusyError`.
 */
export class RestoreBusyError extends Error {
  constructor() {
    super("The document is being compacted. Try the restore again in a moment.");
    this.name = "RestoreBusyError";
  }
}

export type EpochGuardedRestore = {
  /** Applies the restore to the live document (one transaction). */
  apply: () => void;
  /** Saves at once; rejects with the server's error. */
  save: () => Promise<void>;
  /** Re-reads the server state into the live document. */
  reread: () => Promise<void>;
  /** True while a compaction rewrites the document (#2446). */
  isCompacting?: () => boolean;
};

/** `409 epoch_changed` from the collab PUT. */
export function isEpochChangedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, code, message } = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
  };
  if (status !== undefined && status !== 409) return false;
  if (code === "epoch_changed") return true;
  return typeof message === "string" && /epoch_changed/.test(message);
}

export async function runRestoreWithEpochGuard(restore: EpochGuardedRestore): Promise<void> {
  const applyOnce = () => {
    if (restore.isCompacting?.()) throw new RestoreBusyError();
    restore.apply();
  };
  applyOnce();
  try {
    await restore.save();
  } catch (error) {
    if (!isEpochChangedError(error)) throw error;
    await restore.reread();
    applyOnce();
    await restore.save();
  }
}
