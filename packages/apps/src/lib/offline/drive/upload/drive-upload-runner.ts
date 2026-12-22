import { startDriveUploadLeaveWarning } from "@/lib/offline/drive/upload/drive-upload-leave-warning";
import {
  clearDriveUploadBytesSent,
  reportDriveUploadBytesSent,
} from "@/lib/offline/drive/upload/drive-upload-live-bytes";
import { driveJmapSession } from "@/lib/api/wgw/drive-jmap";
import { withCrossTabLock, type WithCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import { wakeAfterWrite } from "@/lib/live/wake/wake-after-write";
import { drivePathWakeTargets } from "@/lib/live/wake/wake-targets";
import { findUploadPlaceholder } from "@/lib/offline/drive/upload/drive-upload-placeholders";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { onDriveUploadQueueChanged } from "@/lib/offline/drive/upload/drive-upload-events";
import { classifyDriveUploadFailure } from "@/lib/offline/drive/upload/drive-upload-failure";
import { createDriveUploadFolder } from "@/lib/offline/drive/upload/drive-upload-folder-create";
import {
  failDriveUploadFolderDescendants,
  recordDriveUploadFolderPlacing,
  resolveDriveUploadFolder,
} from "@/lib/offline/drive/upload/drive-upload-folder-store";
import { completeDriveUpload } from "@/lib/offline/drive/upload/drive-upload-handoff";
import { driveUploaderLockName } from "@/lib/offline/drive/upload/drive-upload-lock-name";
import {
  forgetUploadInMemory,
  isUploadHeldByAnotherTab,
  uploadFromMemory,
  uploadMemoryTabId,
} from "@/lib/offline/drive/upload/drive-upload-memory";
import { migrateDriveOutboxUploads } from "@/lib/offline/drive/upload/drive-upload-outbox-migration";
import type { OfflineDriveUploadItemRow } from "@/lib/offline/drive/upload/drive-upload-schema";
import { serverSpaceForDriveUpload } from "@/lib/offline/drive/upload/drive-upload-space-check";
import {
  deferDriveUploadSpaceCheck,
  failDriveUpload,
  listStartableDriveUploads,
  markDriveUploadStarted,
  nextDriveUploadRetryAt,
  readDriveUploadBatch,
  readDriveUploadBlob,
  readDriveUploadQueueRows,
  recordDriveUploadCreated,
  recordDriveUploadPlacing,
  requeueDriveUpload,
  resumeDriveUploadQueue,
  saveDriveUploadProgress,
  skipDriveUploadItem,
} from "@/lib/offline/drive/upload/drive-upload-store";
import { transferDriveUpload } from "@/lib/offline/drive/upload/drive-upload-transfer";

/** Wait before trying again after a network drop, and before the first retry after a hiccup. */
export const DRIVE_UPLOAD_RETRY_DELAY_MS = 30_000;
/** Longest wait between retries after hiccups in a row (the wait doubles each time). */
export const DRIVE_UPLOAD_MAX_RETRY_DELAY_MS = 8 * 60_000;
/** While the server is full: how often the uploader asks `Quota/get` for room. */
export const DRIVE_UPLOAD_SPACE_POLL_MS = 60_000;
/** Server full, free space unknown: first wait between automatic tries of the file. */
export const DRIVE_UPLOAD_FULL_PROBE_MS = 5 * 60_000;
/** Longest wait between automatic tries while the server is full and its space unknown. */
export const DRIVE_UPLOAD_MAX_FULL_PROBE_MS = 60 * 60_000;

/**
 * Wait before the next space check of a file that hit a full server, after
 * `probes` automatic tries while the free space was unknown: one minute
 * at first, then 5 min, 10 min, … up to an hour.
 */
export function driveUploadSpaceCheckDelay(probes = 0): number {
  if (probes <= 0) return DRIVE_UPLOAD_SPACE_POLL_MS;
  return Math.min(DRIVE_UPLOAD_MAX_FULL_PROBE_MS, DRIVE_UPLOAD_FULL_PROBE_MS * 2 ** (probes - 1));
}

/** Backoff after the `failures`-th hiccup in a row: 30 s, 1 min, 2 min, … up to 8 min. */
export function driveUploadRetryDelay(failures: number): number {
  const doubled = DRIVE_UPLOAD_RETRY_DELAY_MS * 2 ** Math.max(0, failures - 1);
  return Math.min(DRIVE_UPLOAD_MAX_RETRY_DELAY_MS, doubled);
}

/** `wait`: the item waits in the queue until its `retryAt`. */
type UploadOutcome = "next" | "stop" | "wait";

export type DriveUploaderOptions = {
  lock?: WithCrossTabLock;
};

/**
 * One uploader per account and tab. Every tab with queued files asks for the
 * account's uploader lock; the holder drains the queue strictly one file at a
 * time, and the others wait in the lock to take over when it is done or its
 * tab closes. Uploads run only while a tab is open; `startDriveUploader` on
 * app start picks up whatever is left.
 */
export class DriveUploader {
  private readonly lock: WithCrossTabLock;
  private readonly stopController = new AbortController();
  private active = false;
  private running: Promise<void> = Promise.resolve();
  private dirty = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private spaceTimer: ReturnType<typeof setTimeout> | null = null;
  private outboxMigrated = false;
  private idleWaiters: Array<() => void> = [];
  private readonly cleanups: Array<() => void> = [];

  constructor(
    readonly username: string,
    options: DriveUploaderOptions = {},
  ) {
    this.lock = options.lock ?? withCrossTabLock;
    this.cleanups.push(onDriveUploadQueueChanged(username, () => this.wake()));
    if (typeof window !== "undefined") {
      const onWakeEvent = () => this.wake();
      window.addEventListener("online", onWakeEvent);
      this.cleanups.push(() => window.removeEventListener("online", onWakeEvent));
      // A page restored from the back-forward cache does not remount, and its
      // fallback lock was released on `pagehide`, so it must wake itself.
      window.addEventListener("pageshow", onWakeEvent);
      this.cleanups.push(() => window.removeEventListener("pageshow", onWakeEvent));
    }
  }

  wake(): void {
    if (this.stopController.signal.aborted) return;
    if (this.active) {
      this.dirty = true;
      return;
    }
    this.active = true;
    this.running = this.cycle()
      .catch((error: unknown) => console.warn("[drive-upload] uploader cycle failed", error))
      .finally(() => {
        this.active = false;
        if (this.dirty && !this.stopController.signal.aborted) {
          this.dirty = false;
          this.wake();
          return;
        }
        this.resolveIdle();
      });
  }

  /** Resolves once the uploader has nothing left to do. For tests and diagnostics. */
  whenIdle(): Promise<void> {
    if (!this.active) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Settles once the cycle in flight has made its last IndexedDB write. */
  async stop(): Promise<void> {
    this.stopController.abort();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.spaceTimer) clearTimeout(this.spaceTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    await this.running;
    this.resolveIdle();
  }

  private resolveIdle(): void {
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private async cycle(): Promise<void> {
    await this.migrateOutboxOnce();
    if (!readBrowserOnline()) return;
    if (await this.waitForServerSpace()) return;
    const now = Date.now();
    if ((await listStartableDriveUploads(this.username, now)).length > 0) {
      await this.lock(driveUploaderLockName(this.username), ({ signal }) => this.drain(signal), {
        signal: this.stopController.signal,
      });
    }
    await this.scheduleRetryWake(now);
  }

  /**
   * Every tab, not just the one that saw the hiccup, wakes when the next
   * waiting item is due: that tab may close before then.
   */
  private async scheduleRetryWake(now: number): Promise<void> {
    const due = await nextDriveUploadRetryAt(this.username, now);
    if (due === null || this.stopController.signal.aborted) return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null;
        this.wake();
      },
      Math.max(0, due - Date.now()),
    );
  }

  /**
   * Files a previous version left in the outbox as base64 move into the queue
   * once per tab and app start (again later while their folder is unknown).
   */
  private async migrateOutboxOnce(): Promise<void> {
    if (this.outboxMigrated) return;
    try {
      const { waiting } = await migrateDriveOutboxUploads(this.username);
      this.outboxMigrated = waiting === 0;
    } catch (error) {
      console.warn("[drive-upload] outbox migration failed", error);
    }
  }

  /**
   * `paused_server_full`: an item hit a full server, so nothing starts. Once
   * its time has come, ask `Quota/get` whether its target root has room for
   * the rest of it; if so, resume the queue, else ask again later. Without a
   * quota to ask, the item is simply tried again, each time after a longer
   * wait. True while the queue stays paused.
   */
  private async waitForServerSpace(): Promise<boolean> {
    const rows = await readDriveUploadQueueRows(this.username);
    const waiting = rows.items.find(
      (item) => item.status === "failed" && item.error?.code === "server_full",
    );
    if (!waiting) return false;
    const due = waiting.retryAt ?? 0;
    if (due > Date.now()) {
      this.scheduleSpaceCheck(due - Date.now());
      return true;
    }
    const folderPath = rows.folderPaths?.get(waiting.id);
    const space = await serverSpaceForDriveUpload(this.username, waiting, folderPath);
    if (space !== "full") {
      await resumeDriveUploadQueue(this.username, { probe: space === "unknown" });
      return false;
    }
    await deferDriveUploadSpaceCheck(
      this.username,
      waiting.id,
      Date.now() + DRIVE_UPLOAD_SPACE_POLL_MS,
    );
    return true;
  }

  private scheduleSpaceCheck(delay: number): void {
    if (this.spaceTimer) clearTimeout(this.spaceTimer);
    this.spaceTimer = setTimeout(() => {
      this.spaceTimer = null;
      this.wake();
    }, delay);
  }

  private async drain(lockSignal: AbortSignal): Promise<void> {
    const skipped = new Set<string>();
    // Losing the lock or stopping (sign-out) aborts the request in flight.
    const signal = eitherSignal(lockSignal, this.stopController.signal);
    for (;;) {
      if (signal.aborted) return;
      if (!readBrowserOnline()) return;
      const next = await this.pickNext(skipped);
      if (!next) return;
      const outcome = await this.uploadOne(next, signal);
      if (outcome === "stop" || outcome === "wait") return;
    }
  }

  /** Oldest startable item this tab can upload. Direct uploads need their tab. */
  private async pickNext(skipped: Set<string>): Promise<OfflineDriveUploadItemRow | null> {
    for (const item of await listStartableDriveUploads(this.username)) {
      if (skipped.has(item.id)) continue;
      if (item.localCopy) return item;
      if (item.memoryOwner === uploadMemoryTabId() && uploadFromMemory(item.id)) return item;
      if (item.memoryOwner !== uploadMemoryTabId() && (await isUploadHeldByAnotherTab(item.id))) {
        skipped.add(item.id);
        continue;
      }
      await failDriveUpload(this.username, item.id, {
        code: "no_local_copy",
        message: "This file was not stored on the device. Add it again.",
      });
    }
    return null;
  }

  private async uploadOne(
    item: OfflineDriveUploadItemRow,
    signal: AbortSignal,
  ): Promise<UploadOutcome> {
    if (item.kind === "folder") return this.createFolder(item, signal);
    const blob = item.localCopy
      ? await readDriveUploadBlob(this.username, item.id)
      : (uploadFromMemory(item.id) ?? null);
    if (!blob) {
      await failDriveUpload(this.username, item.id, {
        code: item.localCopy ? "permanent" : "no_local_copy",
        message: "The stored file is missing. Add it again.",
      });
      return "next";
    }
    if (!(await markDriveUploadStarted(this.username, item.id))) return "next";
    try {
      const session = await driveJmapSession();
      const batch = await readDriveUploadBatch(this.username, item.batchId);
      const result = await transferDriveUpload(
        session,
        {
          username: this.username,
          folderId: item.targetFolder.id,
          name: item.name,
          mimeType: item.mimeType,
          blob,
          ...(batch?.conflict ? { conflict: batch.conflict } : {}),
          ...(item.replaceTarget ? { replaceTarget: item.replaceTarget } : {}),
          ...(item.chunk ? { chunk: item.chunk } : {}),
          ...(item.createdNodeId ? { createdNodeId: item.createdNodeId } : {}),
          ...(item.placing ? { placing: item.placing } : {}),
          onPlacing: (placing) => recordDriveUploadPlacing(this.username, item.id, placing),
          onCreated: (nodeId, notice) =>
            recordDriveUploadCreated(this.username, item.id, nodeId, notice),
          onBytesSent: (bytesSent) => reportDriveUploadBytesSent(item.id, bytesSent),
          onProgress: (update) =>
            saveDriveUploadProgress(this.username, item.id, {
              chunk: update.state,
              bytesDone: update.bytesDone,
              ...(update.phase ? { phase: update.phase } : {}),
              ...(update.assembledBytes !== undefined
                ? { assembledBytes: update.assembledBytes }
                : {}),
            }),
        },
        signal,
      );
      if (result.kind === "skipped") {
        await skipDriveUploadItem(this.username, item.id);
        return "next";
      }
      const wakePath = await this.placeholderFolder(item.id);
      await completeDriveUpload(this.username, {
        item,
        keepOffline: batch?.keepOffline ?? "remove",
        node: result.node,
        finalName: result.finalName,
        blob: item.localCopy ? blob : null,
      });
      forgetUploadInMemory(item.id);
      wakeDriveFolder(wakePath);
      return "next";
    } catch (error) {
      return this.handleFailure(item, error, signal);
    } finally {
      clearDriveUploadBytesSent(item.id);
    }
  }

  /**
   * One folder of a folder upload, parents first: create it (or find the
   * one an earlier attempt made), then point its items at it. A folder that
   * fails takes everything below it along.
   */
  private async createFolder(
    item: OfflineDriveUploadItemRow,
    signal: AbortSignal,
  ): Promise<UploadOutcome> {
    if (!(await markDriveUploadStarted(this.username, item.id))) return "next";
    try {
      const session = await driveJmapSession();
      const node = await createDriveUploadFolder(
        session,
        {
          parentId: item.targetFolder.id,
          name: item.name,
          sourceName: item.sourceName ?? item.name,
          onExisting: item.onExisting ?? "merge",
          ...(item.placing ? { placing: item.placing } : {}),
          onPlacing: (placing) => recordDriveUploadFolderPlacing(this.username, item.id, placing),
        },
        signal,
      );
      const wakePath = await this.placeholderFolder(item.id);
      await resolveDriveUploadFolder(this.username, item.id, node);
      wakeDriveFolder(wakePath);
      return "next";
    } catch (error) {
      const outcome = await this.handleFailure(item, error, signal);
      await failDriveUploadFolderDescendants(this.username, item.id);
      return outcome;
    }
  }

  /** Cache path of the folder the item's placeholder sits in, read before the queue drops it. */
  private async placeholderFolder(itemId: string): Promise<string | null> {
    return (await findUploadPlaceholder(this.username, itemId))?.parentPath ?? null;
  }

  private async handleFailure(
    item: OfflineDriveUploadItemRow,
    error: unknown,
    signal: AbortSignal,
  ): Promise<UploadOutcome> {
    const failure = classifyDriveUploadFailure(error);
    // A reason of its own (too large, server full, access, folder gone, https
    // needed) stands even when the lock was lost meanwhile. None of them is
    // retried with backoff; a full server pauses the whole queue.
    if (failure.kind === "fail" && failure.error.code !== "permanent") {
      const serverFull = failure.error.code === "server_full";
      await failDriveUpload(this.username, item.id, failure.error, {
        keepProgress: failure.keepProgress,
        ...(serverFull
          ? { checkSpaceAt: Date.now() + driveUploadSpaceCheckDelay(item.serverFullProbes) }
          : {}),
      });
      return "next";
    }
    if (signal.aborted || !readBrowserOnline()) {
      // Lost the lock, stopped, or went offline: the `online` or `pageshow` event resumes.
      await requeueDriveUpload(this.username, item.id, { countFailure: false });
      return "stop";
    }
    // The item waits in every tab, not just this one, before it is tried again.
    if (failure.kind === "network") {
      // The browser says online but the request never arrived: try again later.
      await requeueDriveUpload(this.username, item.id, {
        countFailure: false,
        retryAt: Date.now() + DRIVE_UPLOAD_RETRY_DELAY_MS,
      });
      return "wait";
    }
    if (failure.kind === "transient") {
      // Backoff: the wait doubles with every hiccup in a row.
      const retryIn = driveUploadRetryDelay(item.transientFailures + 1);
      await requeueDriveUpload(this.username, item.id, {
        countFailure: true,
        message: failure.message,
        retryAt: Date.now() + retryIn,
      });
      return "wait";
    }
    await failDriveUpload(this.username, item.id, failure.error);
    return "next";
  }
}

/** A finished file or folder wakes the Team or Project room of the folder it landed in (#2983). */
function wakeDriveFolder(folderPath: string | null): void {
  if (folderPath === null) return;
  wakeAfterWrite(drivePathWakeTargets(folderPath));
}

function eitherSignal(a: AbortSignal, b: AbortSignal): AbortSignal {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (a.aborted || b.aborted) abort();
  a.addEventListener("abort", abort, { once: true });
  b.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

const uploaders = new Map<string, DriveUploader>();
const leaveWarnings = new Map<string, () => void>();

/** Start (or wake) this tab's uploader for the account. Safe to call repeatedly. */
export function startDriveUploader(
  username: string,
  options?: DriveUploaderOptions,
): DriveUploader {
  const key = username.trim().toLowerCase();
  let uploader = uploaders.get(key);
  if (!uploader) {
    uploader = new DriveUploader(username, options);
    uploaders.set(key, uploader);
    leaveWarnings.set(key, startDriveUploadLeaveWarning(username));
  }
  uploader.wake();
  return uploader;
}

export async function stopAllDriveUploaders(): Promise<void> {
  const stopping = [...uploaders.values()].map((uploader) => uploader.stop());
  uploaders.clear();
  for (const stopWarning of leaveWarnings.values()) stopWarning();
  leaveWarnings.clear();
  await Promise.all(stopping);
}
