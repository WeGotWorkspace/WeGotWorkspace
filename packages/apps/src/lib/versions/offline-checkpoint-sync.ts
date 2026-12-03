import {
  fetchFileVersionContent,
  FileVersionsRequestError,
  uploadFileVersionCheckpointBlob,
  uploadFileVersionCheckpoints,
} from "@/lib/api/wgw/file-versions";
import { getConnectivitySnapshot, subscribeBrowserOnline } from "@/lib/offline/core/browser-online";
import { withCrossTabLockIfFree } from "@/lib/offline/core/cross-tab-lock";
import type { WgwOfflineDatabase } from "@/lib/offline/core/offline-db";
import type {
  VersionCheckpointBaseRow,
  VersionCheckpointRow,
} from "@/lib/offline/versions/versions-schema";
import { sha256Hex } from "@/lib/versions/line-diff";
import { flushOfflineCollabEdits } from "@/lib/versions/offline-checkpoint-edits";
import {
  planCheckpointBatches,
  replayCheckpoints,
  scriptBetween,
  wireCheckpoint,
  type PlannedCheckpoint,
} from "@/lib/versions/offline-checkpoint-rules";
import {
  deleteRun,
  listRunCheckpoints,
  listRuns,
  markCheckpointsUploaded,
  pruneLatestBases,
  rebaseRun,
  updateRun,
  versionsDb,
} from "@/lib/versions/offline-checkpoint-store";
import { serialPerRoom } from "@/lib/versions/offline-room-queue";
import { notifyOfflineVersionChange } from "@/lib/versions/offline-version-events";
import { fillOfflineVersionCache } from "@/lib/versions/offline-version-cache";
import type { FileVersionCheckpointUploadRequest } from "@/lib/versions/types";
import { VERSION_LIMITS } from "@/lib/versions/types";

/**
 * Uploads offline checkpoints (Epic #2399, spec § Offline, Upload order):
 *
 * 1. Each run's checkpoints go up in batches of at most
 *    `CHECKPOINT_BATCH_BYTES`; the first batch names the stored base, each
 *    later one the last version the batch before it returned. A checkpoint
 *    whose script alone does not fit goes as a `blobId`.
 * 2. Without a save yet, the run keeps its last version as `uploadedTip`; the
 *    next collab save sends it as `X-Wgw-Merges-Checkpoint` and then the run
 *    is deleted (see `offline-collab-base.ts`).
 * 3. When a save went first (`mergedInto`), the last batch carries it and the
 *    run is deleted once that lands. A save that lands while an upload is on
 *    its way is linked by sending the last checkpoint again: checkpoint ids
 *    make that retry return the stored version, and the link is set then.
 *
 * On `base_missing` or `base_changed` the first waiting checkpoint is diffed
 * against the server's head and sent once more; if that fails too, the run
 * waits for the next sync. The save never waits on any of this.
 */

export type CheckpointSyncDeps = {
  upload: (body: FileVersionCheckpointUploadRequest) => Promise<string[]>;
  fetchContent: (versionId: string) => Promise<string>;
  uploadBlob: (text: string) => Promise<string>;
  /** After a run's history reached the server (refreshes the offline history cache). */
  onRunUploaded?: (run: VersionCheckpointBaseRow) => void;
  now?: () => number;
};

const liveDeps: CheckpointSyncDeps = {
  upload: uploadFileVersionCheckpoints,
  fetchContent: (versionId) => fetchFileVersionContent(versionId),
  uploadBlob: uploadFileVersionCheckpointBlob,
  onRunUploaded: (run) => {
    if (!run.nodeId) return;
    notifyOfflineVersionChange(run.nodeId);
    // "When the file syncs": this device's history just changed on the server.
    void fillOfflineVersionCache({ nodeId: run.nodeId, path: run.room }).catch((error: unknown) =>
      console.warn("[versions] history cache fill failed", error),
    );
  },
};

let depsOverride: CheckpointSyncDeps | null = null;

/** Runs older than this are dropped: the server keeps a waiting tip that long too. */
const RUN_MAX_AGE_MS = VERSION_LIMITS.HISTORY_CACHE_DAYS * 24 * 60 * 60 * 1000;

const SYNC_LOCK = "wgw-version-checkpoint-sync";

export type RunSyncOutcome = "deleted" | "uploaded" | "waiting" | "failed";

/** Uploads every run of the account. Returns the outcome per run id. */
export async function syncOfflineCheckpoints(
  deps: CheckpointSyncDeps = depsOverride ?? liveDeps,
): Promise<Map<string, RunSyncOutcome>> {
  const outcomes = new Map<string, RunSyncOutcome>();
  const db = versionsDb();
  if (!db || !getConnectivitySnapshot()) return outcomes;
  await flushOfflineCollabEdits();
  const now = deps.now?.() ?? Date.now();
  await pruneLatestBases(db, now - RUN_MAX_AGE_MS).catch(() => undefined);
  for (const run of await listRuns(db)) {
    let outcome: RunSyncOutcome;
    try {
      outcome = await serialPerRoom(run.room, () => syncRun(db, run.id, deps, now));
    } catch (error) {
      outcome = "failed";
      if (isPermanentRefusal(error)) {
        // The server will never take this run (no edit access any more, a
        // script it refuses): its edits are saved anyway, only history is lost.
        console.warn("[versions] offline checkpoints refused; run dropped", error);
        await serialPerRoom(run.room, () => deleteRun(db, run.id)).catch(() => undefined);
        outcome = "deleted";
      } else {
        console.warn(
          "[versions] offline checkpoint upload failed; retried on the next sync",
          error,
        );
      }
    }
    outcomes.set(run.id, outcome);
  }
  return outcomes;
}

async function syncRun(
  db: WgwOfflineDatabase,
  runId: string,
  deps: CheckpointSyncDeps,
  now: number,
): Promise<RunSyncOutcome> {
  const run = (await listRuns(db)).find((row) => row.id === runId);
  if (!run) return "deleted";
  const checkpoints = await listRunCheckpoints(db, run.id);
  if (!run.nodeId || now - run.createdAt > RUN_MAX_AGE_MS) {
    await deleteRun(db, run.id);
    return "deleted";
  }
  // Online again: this run takes no more checkpoints; new offline edits start a new run.
  if (!run.closedAt) await updateRun(db, run.id, { closedAt: now });
  if (checkpoints.length === 0) {
    await deleteRun(db, run.id);
    return "deleted";
  }

  const contents = replayCheckpoints(run.text, checkpoints);
  const firstWaiting = checkpoints.findIndex((row) => !row.versionId);
  const last = checkpoints.at(-1)!;
  if (firstWaiting === -1) {
    if (!run.mergedInto) return "waiting";
    // A save landed after the upload: send the tip again with `mergedInto`.
    const previous = checkpoints.at(-2);
    await sendBatch(
      deps,
      run,
      [{ row: last, content: contents.at(-1)!, script: last.script }],
      previous?.versionId
        ? { id: previous.versionId, sha256: previous.sha256 }
        : { id: run.baseVersionId, sha256: run.baseSha256 },
      run.mergedInto,
    );
    await deleteRun(db, run.id);
    deps.onRunUploaded?.(run);
    return "deleted";
  }

  let base =
    firstWaiting === 0
      ? { id: run.baseVersionId, sha256: run.baseSha256 }
      : {
          id: checkpoints[firstWaiting - 1]!.versionId!,
          sha256: checkpoints[firstWaiting - 1]!.sha256,
        };
  const planned: PlannedCheckpoint[] = checkpoints
    .slice(firstWaiting)
    .map((row, i) => ({ row, content: contents[firstWaiting + i]!, script: row.script }));
  const queue = planCheckpointBatches(planned);
  let rebased = false;
  let ids: string[] = [];
  while (queue.length > 0) {
    const batch = queue[0]!;
    const mergedInto = queue.length === 1 ? (run.mergedInto ?? null) : null;
    try {
      ids = await sendBatch(deps, run, batch, base, mergedInto);
    } catch (error) {
      if (rebased || !isRebase(error)) throw error;
      rebased = true;
      // Re-plan everything still waiting: a rebased first script can be
      // larger, so the batches are cut again rather than sent as one body.
      const rebase = await rebaseFirst(
        db,
        deps,
        run,
        checkpoints.slice(0, firstWaiting),
        queue.flat(),
        error.headVersionId,
      );
      base = rebase.base;
      queue.splice(0, queue.length, ...rebase.batches);
      continue;
    }
    queue.shift();
    await markCheckpointsUploaded(
      db,
      batch.map((each, i) => ({ checkpointId: each.row.checkpointId, versionId: ids[i]! })),
    );
    base = { id: ids.at(-1)!, sha256: batch.at(-1)!.row.sha256 };
  }
  deps.onRunUploaded?.(run);
  if (run.mergedInto) {
    await deleteRun(db, run.id);
    return "deleted";
  }
  await updateRun(db, run.id, { uploadedTip: ids.at(-1)! });
  return "uploaded";
}

/**
 * 4xx answers a retry cannot change. 401, 408, 409 and 429 are retried on the
 * next sync, and so is 413: a body over the cap is a planning bug, not a
 * reason to lose the history (runs still expire after 30 days).
 */
function isPermanentRefusal(error: unknown): boolean {
  if (!(error instanceof FileVersionsRequestError)) return false;
  return (
    error.status >= 400 && error.status < 500 && ![401, 408, 409, 413, 429].includes(error.status)
  );
}

function isRebase(error: unknown): error is FileVersionsRequestError & { headVersionId: string } {
  return (
    error instanceof FileVersionsRequestError &&
    error.status === 409 &&
    (error.code === "base_missing" || error.code === "base_changed") &&
    typeof error.headVersionId === "string"
  );
}

/**
 * Rebase (spec § Offline, Rebase): the first checkpoint's content is diffed
 * against the server head's content. Contents come from the stored base and
 * scripts, so nothing typed offline depends on the old base.
 */
async function rebaseFirst(
  db: WgwOfflineDatabase,
  deps: CheckpointSyncDeps,
  run: VersionCheckpointBaseRow,
  uploaded: VersionCheckpointRow[],
  waiting: PlannedCheckpoint[],
  headVersionId: string,
): Promise<{ base: { id: string; sha256: string }; batches: PlannedCheckpoint[][] }> {
  const headText = await deps.fetchContent(headVersionId);
  const [first, ...rest] = waiting;
  const script = scriptBetween(headText, first!.content);
  const base = { id: headVersionId, sha256: await sha256Hex(headText) };
  // Stored before the send: if its answer is lost, the next sync plans these
  // same batches instead of the original grouping the server may have split.
  await rebaseRun(db, {
    runId: run.id,
    baseVersionId: base.id,
    baseSha256: base.sha256,
    text: headText,
    firstCheckpointId: first!.row.checkpointId,
    firstScript: script,
    uploadedCheckpointIds: uploaded.map((row) => row.checkpointId),
  });
  return { base, batches: planCheckpointBatches([{ ...first!, script }, ...rest]) };
}

async function sendBatch(
  deps: CheckpointSyncDeps,
  run: VersionCheckpointBaseRow,
  batch: PlannedCheckpoint[],
  base: { id: string; sha256: string },
  mergedInto: string | null,
): Promise<string[]> {
  const checkpoints = [];
  for (const planned of batch) {
    const blobId = planned.script ? null : await deps.uploadBlob(planned.content);
    checkpoints.push(wireCheckpoint(planned, blobId));
  }
  return deps.upload({
    nodeId: run.nodeId!,
    baseVersionId: base.id,
    baseSha256: base.sha256,
    ...(mergedInto ? { mergedInto } : {}),
    checkpoints,
  });
}

let scheduled = false;
let running: Promise<unknown> | null = null;
let again = false;

/** Runs a sync soon, once per tab and per browser at a time. */
export function scheduleOfflineCheckpointSync(): void {
  ensureOfflineCheckpointSyncListener();
  if (running) {
    again = true;
    return;
  }
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    running = withCrossTabLockIfFree(SYNC_LOCK, () => syncOfflineCheckpoints())
      .catch((error: unknown) => console.warn("[versions] offline checkpoint sync failed", error))
      .finally(() => {
        running = null;
        if (again) {
          again = false;
          scheduleOfflineCheckpointSync();
        }
      });
  });
}

let unsubscribeOnline: (() => void) | null = null;
let wasOnline: boolean | null = null;

/**
 * Uploads on every return of the connection, and once when first called (runs
 * a closed tab left behind). Idempotent.
 */
export function ensureOfflineCheckpointSyncListener(): void {
  if (unsubscribeOnline || typeof window === "undefined") return;
  unsubscribeOnline = subscribeBrowserOnline(() => {
    const online = getConnectivitySnapshot();
    const cameOnline = online && wasOnline !== true;
    wasOnline = online;
    if (cameOnline) scheduleOfflineCheckpointSync();
  });
}

/** For unit tests only. */
export function setOfflineCheckpointSyncDepsForTests(deps: CheckpointSyncDeps | null): void {
  depsOverride = deps;
}

/** For unit tests only. */
export function resetOfflineCheckpointSyncForTests(): void {
  unsubscribeOnline?.();
  unsubscribeOnline = null;
  wasOnline = null;
  scheduled = false;
  running = null;
  again = false;
  depsOverride = null;
}
