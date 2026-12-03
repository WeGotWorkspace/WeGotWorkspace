import { driveJmapSession, type DriveJmapSession } from "@/lib/api/wgw/drive-jmap";
import { withCrossTabLock, type WithCrossTabLock } from "@/lib/cross-tab/cross-tab-lock";
import {
  backgroundSyncPacer,
  isRateLimitedError,
  retryAfterMsFromError,
  type BackgroundSyncPacer,
} from "@/lib/offline/core/background-sync-pacer";
import { readBrowserOnline } from "@/lib/offline/core/browser-online";
import { eitherSignal } from "@/lib/offline/core/either-signal";
import {
  DRIVE_UPLOAD_MAX_RETRY_DELAY_MS,
  DRIVE_UPLOAD_RETRY_DELAY_MS,
  driveUploadRetryDelay,
} from "@/lib/offline/drive/upload/drive-upload-runner";
import {
  sendDriveUploadBytes,
  type SendDriveUploadInput,
} from "@/lib/offline/drive/upload/drive-upload-chunked";
import {
  createJmapImportClient,
  type ImportClient,
  type ImportServerState,
} from "@/lib/offline/import/import-client";
import { onImportQueueChanged } from "@/lib/offline/import/import-events";
import { classifyImportFailure, keepsImportFiles } from "@/lib/offline/import/import-failure";
import { importKindDefinition } from "@/lib/offline/import/import-kinds";
import { importerLockName } from "@/lib/offline/import/import-lock-name";
import {
  isUploadHeldByAnotherTab,
  uploadMemoryTabId,
} from "@/lib/offline/drive/upload/drive-upload-memory";
import {
  importBlobId,
  type ImportJobError,
  ImportCounts,
  OfflineImportJobRow,
} from "@/lib/offline/import/import-schema";
import {
  addImportCounts,
  completeImportJob,
  failImportJob,
  listStartableImportJobs,
  mergeFirstErrors,
  nextImportRetryAt,
  patchImportJob,
  readImportFile,
  requeueImportJob,
} from "@/lib/offline/import/import-store";

/** Drive's backoff, unchanged: 30 s, 1 min, 2 min … up to 8 min. */
export const IMPORT_RETRY_DELAY_MS = DRIVE_UPLOAD_RETRY_DELAY_MS;
export const IMPORT_MAX_RETRY_DELAY_MS = DRIVE_UPLOAD_MAX_RETRY_DELAY_MS;
export const importRetryDelay = driveUploadRetryDelay;

/** `wait`: the job waits in the queue until its `retryAt`. */
type JobOutcome = "next" | "stop" | "wait";

/** A job that stops with a reason of its own. */
class JobStopped extends Error {
  constructor(readonly reason: ImportJobError) {
    super(reason.message);
  }
}

export type ImporterOptions = {
  lock?: WithCrossTabLock;
  /** The three server methods; defaults to the JMAP client. */
  client?: ImportClient;
  /** Drive's chunked upload; replaceable in tests. */
  send?: (input: SendDriveUploadInput) => Promise<string>;
  session?: () => Promise<DriveJmapSession>;
  /** Background request pacing; defaults to the tab's shared pacer. */
  pacer?: Pick<BackgroundSyncPacer, "acquire" | "reportRateLimited" | "reportSuccess">;
};

/**
 * One importer per account and tab. Every tab with unfinished jobs asks for
 * the account's importer lock (`wgw-importer:<account>`); the holder works
 * strictly one request at a time, oldest job first, and the others wait to
 * take over when it is done or its tab closes. Imports run only while a tab
 * is open; `startImporter` on app start picks up whatever is left.
 *
 * The server cursor is the truth of a `server` job: after a reload the
 * importer simply asks for the next `Import/step`. The file goes up with
 * Drive's chunked upload, so it resumes from the next part.
 */
export class Importer {
  private readonly lock: WithCrossTabLock;
  private readonly client: ImportClient;
  private readonly send: NonNullable<ImporterOptions["send"]>;
  private readonly session: NonNullable<ImporterOptions["session"]>;
  private readonly pacerOverride: ImporterOptions["pacer"];
  private readonly stopController = new AbortController();
  private active = false;
  private running: Promise<void> = Promise.resolve();
  private dirty = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private idleWaiters: Array<() => void> = [];
  private readonly cleanups: Array<() => void> = [];

  constructor(
    readonly username: string,
    options: ImporterOptions = {},
  ) {
    this.lock = options.lock ?? withCrossTabLock;
    this.client = options.client ?? createJmapImportClient();
    this.send = options.send ?? sendDriveUploadBytes;
    this.session = options.session ?? driveJmapSession;
    this.pacerOverride = options.pacer;
    this.cleanups.push(onImportQueueChanged(username, () => this.wake()));
    if (typeof window !== "undefined") {
      const onWakeEvent = () => this.wake();
      for (const name of ["online", "pageshow"] as const) {
        // `pageshow`: a page restored from the back-forward cache does not remount,
        // and its fallback lock was released on `pagehide`, so it wakes itself.
        window.addEventListener(name, onWakeEvent);
        this.cleanups.push(() => window.removeEventListener(name, onWakeEvent));
      }
    }
  }

  private get pacer() {
    return this.pacerOverride ?? backgroundSyncPacer();
  }

  wake(): void {
    if (this.stopController.signal.aborted) return;
    if (this.active) {
      this.dirty = true;
      return;
    }
    this.active = true;
    this.running = this.cycle()
      .catch((error: unknown) => console.warn("[import] importer cycle failed", error))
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

  /** Resolves once the importer has nothing left to do. For tests and diagnostics. */
  whenIdle(): Promise<void> {
    if (!this.active) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Settles once the cycle in flight has made its last IndexedDB write. */
  async stop(): Promise<void> {
    this.stopController.abort();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    await this.running;
    this.resolveIdle();
  }

  private resolveIdle(): void {
    for (const resolve of this.idleWaiters.splice(0)) resolve();
  }

  private async cycle(): Promise<void> {
    if (!readBrowserOnline()) return;
    const now = Date.now();
    if ((await listStartableImportJobs(this.username, now)).length > 0) {
      await this.lock(importerLockName(this.username), ({ signal }) => this.drain(signal), {
        signal: this.stopController.signal,
      });
    }
    await this.scheduleRetryWake(now);
  }

  /** Every tab wakes when the next waiting job is due: this one may close before then. */
  private async scheduleRetryWake(now: number): Promise<void> {
    const due = await nextImportRetryAt(this.username, now);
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

  private async drain(lockSignal: AbortSignal): Promise<void> {
    // Losing the lock or stopping (sign-out) aborts the request in flight.
    const signal = eitherSignal(lockSignal, this.stopController.signal);
    const skipped = new Set<string>();
    for (;;) {
      if (signal.aborted || !readBrowserOnline()) return;
      const next = await this.pickNext(skipped);
      if (!next) return;
      const outcome = await this.runJob(next, signal);
      if (outcome === "stop" || outcome === "wait") return;
    }
  }

  private async pickNext(skipped: Set<string>): Promise<OfflineImportJobRow | null> {
    for (const job of await listStartableImportJobs(this.username)) {
      if (skipped.has(job.id)) continue;
      // A file that fit nowhere on the device lives in one tab's memory: only that tab can send it.
      if (!job.localCopy && job.memoryOwner && job.memoryOwner !== uploadMemoryTabId()) {
        if (await isUploadHeldByAnotherTab(importBlobId(job.id, 0))) {
          skipped.add(job.id);
          continue;
        }
      }
      return job;
    }
    return null;
  }

  private async runJob(job: OfflineImportJobRow, signal: AbortSignal): Promise<JobOutcome> {
    const definition = importKindDefinition(job.kind);
    if (!definition) {
      await failImportJob(this.username, job, {
        code: "unknown_kind",
        message: `This app cannot import "${job.kind}" files.`,
      });
      return "next";
    }
    try {
      if (job.shape === "server") await this.runServerJob(job, signal);
      else if (definition.shape === "client") await this.runClientJob(job, definition, signal);
      return "next";
    } catch (error) {
      return this.handleFailure(job, error, signal);
    }
  }

  // --- server steps ---------------------------------------------------------

  private async runServerJob(start: OfflineImportJobRow, signal: AbortSignal): Promise<void> {
    let job = start;
    if (!job.blobId) job = await this.upload(job, signal);
    if (!job.serverJobId) job = await this.createServerJob(job, signal);
    await this.stepUntilDone(job, signal);
  }

  private async upload(
    job: OfflineImportJobRow,
    signal: AbortSignal,
  ): Promise<OfflineImportJobRow> {
    const file = await readImportFile(this.username, job, 0);
    if (!file) throw new JobStopped(noLocalCopy());
    await patchImportJob(this.username, job.id, { status: "uploading", clearRetryAt: true });
    await this.acquire(signal);
    const session = await this.session();
    const blobId = await this.send({
      session,
      username: this.username,
      name: file.name,
      mimeType: job.mimeType,
      blob: file.blob,
      ...(job.chunk ? { state: job.chunk } : {}),
      signal,
      save: async (update) => {
        await patchImportJob(this.username, job.id, {
          chunk: update.state,
          bytesDone: update.bytesDone,
        });
      },
    });
    this.pacer.reportSuccess();
    return (await patchImportJob(this.username, job.id, { blobId, bytesDone: job.size })) ?? job;
  }

  private async createServerJob(
    job: OfflineImportJobRow,
    signal: AbortSignal,
  ): Promise<OfflineImportJobRow> {
    await this.acquire(signal);
    const created = await this.client.set(
      {
        kind: job.kind,
        blobId: job.blobId!,
        collectionId: job.target.collectionId,
        fileName: job.fileName,
      },
      signal,
    );
    this.pacer.reportSuccess();
    return (
      (await patchImportJob(this.username, job.id, {
        status: "importing",
        serverJobId: created.jobId,
        total: created.total,
        cursor: 0,
        clearRetryAt: true,
      })) ?? job
    );
  }

  private async stepUntilDone(start: OfflineImportJobRow, signal: AbortSignal): Promise<void> {
    let job = start;
    if (job.status !== "importing") {
      job = (await patchImportJob(this.username, job.id, { status: "importing" })) ?? job;
    }
    for (;;) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (!readBrowserOnline()) throw new DOMException("Offline", "AbortError");
      await this.acquire(signal);
      const state = await this.client.step(job.serverJobId!, signal);
      this.pacer.reportSuccess();
      job = (await this.applyServerState(job, state)) ?? job;
      if (state.done) {
        await completeImportJob(this.username, job);
        return;
      }
    }
  }

  /** The server's counts and cursor replace ours: they are cumulative and the truth. */
  private applyServerState(
    job: OfflineImportJobRow,
    state: ImportServerState,
  ): Promise<OfflineImportJobRow | undefined> {
    return patchImportJob(this.username, job.id, {
      cursor: state.cursor,
      total: state.total,
      counts: state.counts,
      firstErrors: mergeFirstErrors([], state.errors),
      transientFailures: 0,
      clearRetryAt: true,
    });
  }

  // --- browser steps --------------------------------------------------------

  private async runClientJob(
    start: OfflineImportJobRow,
    definition: Extract<NonNullable<ReturnType<typeof importKindDefinition>>, { shape: "client" }>,
    signal: AbortSignal,
  ): Promise<void> {
    let job =
      (await patchImportJob(this.username, start.id, {
        status: "importing",
        total: start.fileCount,
        clearRetryAt: true,
      })) ?? start;
    while (job.cursor < job.fileCount) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (!readBrowserOnline()) throw new DOMException("Offline", "AbortError");
      const file = await readImportFile(this.username, job, job.cursor);
      if (!file) throw new JobStopped(noLocalCopy());
      let delta: Partial<ImportCounts>;
      let errorText: string | undefined;
      try {
        const outcome = await definition.runItem({
          job,
          index: job.cursor,
          file: file.blob,
          fileName: file.name,
          signal,
        });
        delta = { [outcome.result]: 1 };
        errorText = outcome.message;
      } catch (error) {
        const failure = classifyImportFailure(error);
        // Offline or a hiccup: this item is tried again. Anything else costs the item only.
        if (failure.kind !== "fail") throw error;
        delta = { failed: 1 };
        errorText = failure.error.message;
      }
      const failed = (delta.failed ?? 0) + (delta.tooLarge ?? 0) > 0;
      job =
        (await patchImportJob(this.username, job.id, {
          cursor: job.cursor + 1,
          counts: addImportCounts(job.counts, delta),
          transientFailures: 0,
          ...(failed && errorText
            ? {
                firstErrors: mergeFirstErrors(job.firstErrors, [
                  { index: job.cursor, label: file.name, message: errorText },
                ]),
              }
            : {}),
        })) ?? job;
    }
    await completeImportJob(this.username, job);
  }

  // --- failures -------------------------------------------------------------

  private async acquire(signal: AbortSignal): Promise<void> {
    await this.pacer.acquire(signal, "bulk");
  }

  private async handleFailure(
    job: OfflineImportJobRow,
    error: unknown,
    signal: AbortSignal,
  ): Promise<JobOutcome> {
    if (error instanceof JobStopped) {
      await failImportJob(this.username, job, error.reason, {
        keepFiles: keepsImportFiles(error.reason.code),
      });
      return "next";
    }
    const failure = classifyImportFailure(error);
    // A reason of its own (no items, access, collection gone, expired) stands even
    // when the lock was lost meanwhile. None of them is retried with backoff.
    if (failure.kind === "fail" && failure.error.code !== "permanent") {
      await failImportJob(this.username, job, failure.error, {
        keepFiles: keepsImportFiles(failure.error.code),
      });
      return "next";
    }
    if (signal.aborted || !readBrowserOnline()) {
      // Lost the lock, stopped, or went offline: `online` or `pageshow` resumes.
      await requeueImportJob(this.username, job, { countFailure: false });
      return "stop";
    }
    if (failure.kind === "network") {
      await requeueImportJob(this.username, job, {
        countFailure: false,
        retryAt: Date.now() + IMPORT_RETRY_DELAY_MS,
      });
      return "wait";
    }
    if (failure.kind === "transient") {
      const rateLimited = isRateLimitedError(error);
      const hint = retryAfterMsFromError(error);
      if (rateLimited) this.pacer.reportRateLimited(hint);
      const backoff = importRetryDelay(job.transientFailures + 1);
      await requeueImportJob(this.username, job, {
        countFailure: true,
        retryAt: Date.now() + Math.max(backoff, hint ?? 0),
      });
      return "wait";
    }
    const reason: ImportJobError =
      failure.kind === "fail" ? failure.error : { code: "permanent", message: String(error) };
    await failImportJob(this.username, job, reason, { keepFiles: true });
    return "next";
  }
}

function noLocalCopy(): ImportJobError {
  return {
    code: "no_local_copy",
    message: "This file was not stored on the device. Add it again.",
  };
}

const importers = new Map<string, Importer>();

/** Start (or wake) this tab's importer for the account. Safe to call repeatedly. */
export function startImporter(username: string, options?: ImporterOptions): Importer {
  const key = username.trim().toLowerCase();
  let importer = importers.get(key);
  if (!importer) {
    importer = new Importer(username, options);
    importers.set(key, importer);
  }
  importer.wake();
  return importer;
}

/** Sign-out: stop importing before the account database goes away. */
export async function stopAllImporters(): Promise<void> {
  const stopping = [...importers.values()].map((importer) => importer.stop());
  importers.clear();
  await Promise.all(stopping);
}
