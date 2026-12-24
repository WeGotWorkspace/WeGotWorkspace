import type { VersionCheckpointRow } from "@/lib/offline/versions/versions-schema";
import { applyEditScript, lineDiffScript, splitLines } from "@/lib/versions/line-diff";
import type { FileVersionCheckpoint, FileVersionEditScript } from "@/lib/versions/types";
import { VERSION_LIMITS } from "@/lib/versions/types";

/**
 * Pure rules of offline checkpoints (Epic #2399, spec § Offline): the rolling
 * head, content replay, and how an upload is cut into batches.
 */

/** The fields of a checkpoint the rolling-head rule reads. */
export type CheckpointHead = Pick<VersionCheckpointRow, "openedAt" | "lastWriteAt"> & {
  name: string | null;
  restoredFrom: string | null;
};

/**
 * True while a write still updates the head: less than `HEAD_WINDOW_S` since
 * it opened and less than `HEAD_IDLE_S` since its last write, as on the
 * server. A named head and an offline restore are sealed at once.
 */
export function checkpointHeadIsOpen(head: CheckpointHead, now: number): boolean {
  if (head.name !== null || head.restoredFrom !== null) return false;
  return (
    now - head.openedAt < VERSION_LIMITS.HEAD_WINDOW_S * 1000 &&
    now - head.lastWriteAt < VERSION_LIMITS.HEAD_IDLE_S * 1000
  );
}

/** What a capture of `text` does to the run. */
export type CaptureStep =
  | { kind: "none" }
  /** The head is open: rewrite its script from the previous checkpoint. */
  | { kind: "update"; script: FileVersionEditScript }
  /** The open head was edited back to the previous checkpoint: drop it. */
  | { kind: "drop" }
  /** Seal the head (if any) and add a checkpoint. */
  | { kind: "append"; script: FileVersionEditScript };

/**
 * `headContent` is the newest checkpoint's content (the base when there is
 * none); `previousContent` the one before it (the base for the first).
 */
export function decideCapture(input: {
  text: string;
  head: CheckpointHead | null;
  headContent: string;
  previousContent: string;
  now: number;
  /** An offline restore or a named version: always a checkpoint of its own. */
  forceAppend?: boolean;
}): CaptureStep {
  const { text, head, headContent, previousContent, now } = input;
  if (input.forceAppend) return { kind: "append", script: scriptBetween(headContent, text) };
  if (text === headContent) return { kind: "none" };
  if (head && checkpointHeadIsOpen(head, now)) {
    if (text === previousContent) return { kind: "drop" };
    return { kind: "update", script: scriptBetween(previousContent, text) };
  }
  return { kind: "append", script: scriptBetween(headContent, text) };
}

/**
 * The line script from `from` to `to`. Over the diff cap or budget it is a
 * whole-file replace: still a valid script, so only scripts are stored.
 */
export function scriptBetween(from: string, to: string): FileVersionEditScript {
  const script = lineDiffScript(from, to);
  if (script) return script;
  const ops: FileVersionEditScript["ops"] = [];
  const fromLines = splitLines(from).length;
  const toLines = splitLines(to);
  if (fromLines > 0) ops.push(["d", fromLines]);
  if (toLines.length > 0) ops.push(["i", toLines]);
  return { v: 1, ops };
}

/** The content of each checkpoint, in order, replayed from the run base. */
export function replayCheckpoints(
  baseText: string,
  checkpoints: ReadonlyArray<Pick<VersionCheckpointRow, "script">>,
): string[] {
  const contents: string[] = [];
  let current = baseText;
  for (const checkpoint of checkpoints) {
    current = applyEditScript(current, checkpoint.script);
    contents.push(current);
  }
  return contents;
}

/** One checkpoint ready for the wire, with its content for a blob or a rebase. */
export type PlannedCheckpoint = {
  row: VersionCheckpointRow;
  content: string;
  /** The script to send; null means send the content as a blob. */
  script: FileVersionEditScript | null;
};

/** JSON size of the wire form of a checkpoint (script or a blob reference). */
function wireBytes(checkpoint: FileVersionCheckpoint): number {
  return new TextEncoder().encode(JSON.stringify(checkpoint)).byteLength + 1;
}

/** Room for the request's own fields (`nodeId`, base, `mergedInto`). */
const REQUEST_OVERHEAD_BYTES = 512;

/** A placeholder blob id, long enough to size a blob checkpoint before its upload. */
const BLOB_ID_SIZE_PLACEHOLDER = "x".repeat(200);

export function wireCheckpoint(
  planned: PlannedCheckpoint,
  blobId: string | null,
): FileVersionCheckpoint {
  const { row } = planned;
  const common = {
    checkpointId: row.checkpointId,
    clientTime: new Date(row.lastWriteAt).toISOString(),
    sha256: row.sha256,
    ...(row.name !== null ? { name: row.name } : {}),
    ...(row.restoredFrom !== null ? { restoredFrom: row.restoredFrom } : {}),
  };
  if (planned.script && blobId === null) return { ...common, script: planned.script };
  return { ...common, blobId: blobId ?? BLOB_ID_SIZE_PLACEHOLDER };
}

/**
 * Marks a checkpoint whose script alone does not fit a batch as a blob, and
 * cuts the list into batches of at most `CHECKPOINT_BATCH_BYTES` of JSON and
 * `CHECKPOINT_MAX_PER_REQUEST` checkpoints, in order.
 */
export function planCheckpointBatches(
  checkpoints: PlannedCheckpoint[],
  limits: { batchBytes?: number; maxPerRequest?: number } = {},
): PlannedCheckpoint[][] {
  const batchBytes = limits.batchBytes ?? VERSION_LIMITS.CHECKPOINT_BATCH_BYTES;
  const maxPerRequest = limits.maxPerRequest ?? VERSION_LIMITS.CHECKPOINT_MAX_PER_REQUEST;
  const room = batchBytes - REQUEST_OVERHEAD_BYTES;
  const batches: PlannedCheckpoint[][] = [];
  let current: PlannedCheckpoint[] = [];
  let currentBytes = 0;
  for (const original of checkpoints) {
    let planned = original;
    let bytes = planned.script ? wireBytes(wireCheckpoint(planned, null)) : Infinity;
    if (bytes > room) {
      planned = { ...planned, script: null };
      bytes = wireBytes(wireCheckpoint(planned, null));
    }
    if (current.length > 0 && (currentBytes + bytes > room || current.length >= maxPerRequest)) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(planned);
    currentBytes += bytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
