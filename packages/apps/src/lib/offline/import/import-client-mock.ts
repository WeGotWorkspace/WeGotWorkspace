import {
  ImportClientError,
  type ImportClient,
  type ImportCreateInput,
  type ImportServerState,
} from "@/lib/offline/import/import-client";
import type { ImportCounts } from "@/lib/offline/import/import-schema";

export type MockImportItemResult = keyof ImportCounts;

type MockJob = {
  input: ImportCreateInput;
  state: ImportServerState;
  results: MockImportItemResult[];
};

/**
 * A stand-in for the server's `Import/set|get|step`, for tests and stories.
 * It holds no file: the test says how many items a blob has and what each
 * item turns into. A step takes `itemsPerStep` items and commits the cursor
 * with them, like the real step; a repeated step after a crash resumes at the
 * cursor and never counts an item twice.
 */
export class MockImportServer implements ImportClient {
  /** blobId -> the result of each item, in order. A number means that many imported items. */
  readonly blobs = new Map<string, MockImportItemResult[]>();
  itemsPerStep = 100;
  /** The next `set` calls answer with this refusal (consumed one per call). */
  refuseSet: ImportClientError[] = [];
  /** The next `step` calls answer with this error (consumed one per call). */
  failSteps: unknown[] = [];
  /** A write access check on every step, like the real server's. */
  targetAccess: "ok" | "forbidden" | "missing" = "ok";
  readonly calls: Array<{ name: "set" | "step" | "get" | "destroy"; jobId?: string }> = [];
  private readonly jobs = new Map<string, MockJob>();
  private nextId = 1;

  addBlob(blobId: string, items: MockImportItemResult[] | number): void {
    this.blobs.set(blobId, typeof items === "number" ? Array(items).fill("imported") : items);
  }

  /** The server swept the job (nobody stepped it for the assembly TTL). */
  expire(jobId: string): void {
    this.jobs.delete(jobId);
  }

  /** The blob expired on the server. */
  expireBlob(blobId: string): void {
    this.blobs.delete(blobId);
  }

  jobIds(): string[] {
    return [...this.jobs.keys()];
  }

  async set(input: ImportCreateInput): Promise<{ jobId: string; total: number }> {
    this.calls.push({ name: "set" });
    const refusal = this.refuseSet.shift();
    if (refusal) throw refusal;
    this.checkTarget();
    const results = this.blobs.get(input.blobId);
    if (!results) throw new ImportClientError("blob_not_found");
    if (results.length === 0) throw new ImportClientError("no_items");
    const jobId = `job-${this.nextId++}`;
    this.jobs.set(jobId, {
      input,
      results,
      state: {
        jobId,
        done: false,
        cursor: 0,
        total: results.length,
        counts: { imported: 0, alreadyThere: 0, tooLarge: 0, failed: 0 },
        errors: [],
      },
    });
    return { jobId, total: results.length };
  }

  async step(jobId: string): Promise<ImportServerState> {
    this.calls.push({ name: "step", jobId });
    const failure = this.failSteps.shift();
    if (failure) throw failure;
    const job = this.jobs.get(jobId);
    if (!job) throw new ImportClientError("job_not_found");
    this.checkTarget();
    const { state } = job;
    const end = Math.min(state.total, state.cursor + this.itemsPerStep);
    for (let index = state.cursor; index < end; index++) {
      const result = job.results[index]!;
      state.counts[result] += 1;
      if (result === "failed" && state.errors.length < 10) {
        state.errors.push({ index, message: "This item could not be imported." });
      }
    }
    state.cursor = end;
    state.done = end >= state.total;
    return structuredClone(state);
  }

  async get(jobId: string): Promise<ImportServerState | null> {
    this.calls.push({ name: "get", jobId });
    const job = this.jobs.get(jobId);
    return job ? structuredClone(job.state) : null;
  }

  async destroy(jobId: string): Promise<void> {
    this.calls.push({ name: "destroy", jobId });
    this.jobs.delete(jobId);
  }

  private checkTarget(): void {
    if (this.targetAccess === "forbidden") throw new ImportClientError("forbidden");
    if (this.targetAccess === "missing") throw new ImportClientError("target_missing");
  }
}
