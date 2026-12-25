/**
 * What the automatic offline copy of Drive file bodies is doing right now, so a
 * row only shows a spinner for a file the current run will still download, and
 * a failed download shows as failed (#2063 measurement 2).
 *
 * - The queue lives in memory ({@link createContentRunQueue}): the run belongs
 *   to this tab, and a closed tab or a reload never leaves a stale mark behind.
 * - Failures are kept in the meta store, so they survive a reload and the next
 *   run can stop retrying a file that keeps failing.
 */
import {
  contentRunKey,
  createContentRunQueue,
  type ContentRunToken,
} from "@/lib/offline/core/content-run-queue";
import { readMeta, writeMeta } from "@/lib/offline/core/meta-store";

const FAILURES_META_KEY = "drive:auto-sync:content-failures";

/** Automatic attempts for one version of a file; after that only a manual pin retries. */
export const MAX_AUTO_CONTENT_ATTEMPTS = 3;

export type DriveContentFailure = {
  /** Failed automatic attempts for this version of the file. */
  attempts: number;
  /** The listing's modified time (seconds) at the last attempt; a newer version starts over. */
  modifiedAt: number;
};

export type DriveContentFailures = Readonly<Record<string, DriveContentFailure>>;

/** One run of the automatic copy; only the account's current run may change its queue. */
export type DriveContentRunToken = ContentRunToken;

const queue = createContentRunQueue();
const key = contentRunKey;

/** Called after the queue changes or a failure is written. */
export const subscribeDriveContentRunState = queue.subscribe;

/**
 * Starts a run for `paths` and replaces any earlier run's queue for this
 * account. A run that was replaced keeps going until its abort lands; its
 * token no longer matches, so it cannot touch the newer run's rows.
 */
export const beginDriveContentRun = queue.begin;

/** True while `token` is still the account's current run. */
export const isCurrentDriveContentRun = queue.isCurrent;

/** One file is done (stored, failed or skipped): it no longer spins. */
export const finishDriveContentRunItem = queue.finishItem;

/** The run ended or was aborted: nothing it left behind still downloads. */
export const endDriveContentRun = queue.end;

/** True while this tab's run will still download `path`. */
export const isDriveContentQueued = queue.isQueued;

export async function readDriveContentFailures(username: string): Promise<DriveContentFailures> {
  try {
    const raw = await readMeta(username, FAILURES_META_KEY, "drive");
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as DriveContentFailures) : {};
  } catch {
    return {};
  }
}

async function writeFailures(username: string, failures: DriveContentFailures): Promise<void> {
  try {
    await writeMeta(username, FAILURES_META_KEY, JSON.stringify(failures), "drive");
  } catch {
    // The row only loses its failed mark.
  }
  queue.notify();
}

/** Writes are chained per account, so two finishing items do not drop each other's update. */
const writeChains = new Map<string, Promise<void>>();

function updateFailures(
  username: string,
  update: (current: Record<string, DriveContentFailure>) => boolean,
): Promise<void> {
  const previous = writeChains.get(username) ?? Promise.resolve();
  const next = previous.then(async () => {
    const current = { ...(await readDriveContentFailures(username)) };
    if (update(current)) await writeFailures(username, current);
  });
  writeChains.set(
    username,
    next.catch(() => undefined),
  );
  return next;
}

/** A download failed while online: count the attempt for this version of the file. */
export function recordDriveContentFailure(
  username: string,
  path: string,
  modifiedAt: number,
): Promise<void> {
  const id = key(path);
  return updateFailures(username, (current) => {
    const previous = current[id];
    const attempts = previous && previous.modifiedAt === modifiedAt ? previous.attempts + 1 : 1;
    current[id] = { attempts, modifiedAt };
    return true;
  });
}

/** The file is stored now (automatically or by a manual pin): drop its failed mark. */
export function clearDriveContentFailure(username: string, path: string): Promise<void> {
  const id = key(path);
  return updateFailures(username, (current) => {
    if (!(id in current)) return false;
    delete current[id];
    return true;
  });
}

/** Whether the automatic copy should try this version of the file again. */
export function shouldAutoRetryDriveContent(
  failure: DriveContentFailure | undefined,
  modifiedAt: number,
): boolean {
  if (!failure || failure.modifiedAt !== modifiedAt) return true;
  return failure.attempts < MAX_AUTO_CONTENT_ATTEMPTS;
}

/** Test hook: forget every in-memory run. */
export function resetDriveContentRunStateForTests(): void {
  queue.reset();
  writeChains.clear();
}
