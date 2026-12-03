import { UnexpectedApiResponseError } from "@/lib/api/api-error";
import { driveJmapSession } from "@/lib/api/wgw/drive-jmap";
import {
  CORE_CAPABILITY,
  JmapMethodError,
  type JmapClient,
  type JmapSetError,
} from "@/lib/jmap-client";
import type { ImportCounts, ImportItemError } from "@/lib/offline/import/import-schema";

/** Vendor capability of the server's import methods (`Import/set`, `Import/get`, `Import/step`). */
export const IMPORT_CAPABILITY = "urn:wgw:jmap:import";

const IMPORT_USING = [CORE_CAPABILITY, IMPORT_CAPABILITY];

/** What `Import/set` needs to create a job from an uploaded file. */
export type ImportCreateInput = {
  kind: string;
  blobId: string;
  /** The collection id as the app's own records use it (an address book id for vCard). */
  collectionId: string;
  /** Not sent: the server job has no file name. Kept for the view. */
  fileName: string;
};

export type ImportCreated = { jobId: string; total: number };

/** Where a server job stands. `counts` and `cursor` are cumulative: the server is the truth. */
export type ImportServerState = {
  jobId: string;
  done: boolean;
  cursor: number;
  total: number;
  counts: ImportCounts;
  errors: ImportItemError[];
};

/**
 * Why the server refused. `job_not_found`: the job was swept (nobody stepped
 * it for the assembly TTL) or never existed for this principal. `forbidden`
 * and `target_missing`: write access to the collection is gone, or the
 * collection is. `blob_not_found`: the uploaded file expired.
 */
export type ImportClientErrorReason =
  | "no_items"
  | "too_large"
  | "forbidden"
  | "target_missing"
  | "job_not_found"
  | "blob_not_found"
  | "unsupported_kind";

export class ImportClientError extends Error {
  constructor(
    readonly reason: ImportClientErrorReason,
    message?: string,
  ) {
    super(message ?? `Import refused: ${reason}`);
    this.name = "ImportClientError";
  }
}

/**
 * The three server methods behind one small interface, so the queue runs
 * against the JMAP client in the app and a mock in tests. Every call honours
 * `signal`; a failed call throws {@link ImportClientError} for a refusal the
 * server named and the transport's own errors otherwise.
 */
export interface ImportClient {
  set(input: ImportCreateInput, signal?: AbortSignal): Promise<ImportCreated>;
  /** One bounded step; repeat until `done`. */
  step(jobId: string, signal?: AbortSignal): Promise<ImportServerState>;
  /** `null` when the server does not know the job. */
  get(jobId: string, signal?: AbortSignal): Promise<ImportServerState | null>;
  /** Removes the job and its index on the server (the person cancelled). */
  destroy(jobId: string, signal?: AbortSignal): Promise<void>;
}

type WireCounts = Partial<Record<"created" | "alreadyThere" | "tooLarge" | "failed", number>>;
type WireJob = {
  id: string;
  status?: "open" | "done";
  itemCount?: number;
  cursor?: number;
  counts?: WireCounts;
  errors?: Array<{ index?: number; code?: string; message?: string }>;
};

const SET_ERROR_REASONS: Record<string, ImportClientErrorReason> = {
  noImportableItems: "no_items",
  tooLarge: "too_large",
  forbidden: "forbidden",
  targetNotFound: "target_missing",
  blobNotFound: "blob_not_found",
};

const METHOD_ERROR_REASONS: Record<string, ImportClientErrorReason> = {
  notFound: "job_not_found",
  forbidden: "forbidden",
  targetNotFound: "target_missing",
  blobNotFound: "blob_not_found",
};

function count(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function toState(wire: WireJob): ImportServerState {
  return {
    jobId: wire.id,
    done: wire.status === "done",
    cursor: count(wire.cursor),
    total: count(wire.itemCount),
    counts: {
      imported: count(wire.counts?.created),
      alreadyThere: count(wire.counts?.alreadyThere),
      tooLarge: count(wire.counts?.tooLarge),
      failed: count(wire.counts?.failed),
    },
    errors: (wire.errors ?? []).map((error) => ({
      ...(typeof error.index === "number" ? { index: error.index } : {}),
      message: error.message ?? "This item could not be imported.",
    })),
  };
}

function refusal(error: unknown): never {
  if (error instanceof JmapMethodError) {
    const reason = METHOD_ERROR_REASONS[error.errorType];
    if (reason) throw new ImportClientError(reason, error.message);
  }
  throw error;
}

export type ImportJmapSession = { client: JmapClient; accountId: string };

/** The JMAP implementation. `session` defaults to the app's shared JMAP session. */
export function createJmapImportClient(
  session: () => Promise<ImportJmapSession> = defaultSession,
): ImportClient {
  return {
    async set(input, signal) {
      const { client, accountId } = await session();
      type SetResponse = {
        created?: Record<string, WireJob> | null;
        notCreated?: Record<string, JmapSetError> | null;
      };
      let response: SetResponse;
      try {
        response = await client.call<SetResponse>(
          "Import/set",
          {
            accountId,
            create: {
              job: {
                kind: input.kind,
                blobId: input.blobId,
                targetId: input.collectionId,
              },
            },
          },
          { using: IMPORT_USING, signal },
        );
      } catch (error) {
        return refusal(error);
      }
      const created = response.created?.job;
      if (created) return { jobId: created.id, total: count(created.itemCount) };
      const setError = response.notCreated?.job;
      if (setError) {
        const reason = SET_ERROR_REASONS[setError.type];
        if (reason) throw new ImportClientError(reason, setError.description);
        throw new UnexpectedApiResponseError(`Import/set failed (${setError.type}).`);
      }
      throw new UnexpectedApiResponseError("Import/set returned no job.");
    },

    async step(jobId, signal) {
      const { client, accountId } = await session();
      try {
        const wire = await client.call<WireJob>(
          "Import/step",
          { accountId, id: jobId },
          { using: IMPORT_USING, signal },
        );
        return toState(wire);
      } catch (error) {
        return refusal(error);
      }
    },

    async get(jobId, signal) {
      const { client, accountId } = await session();
      const response = await client.call<{ list?: WireJob[]; notFound?: string[] }>(
        "Import/get",
        { accountId, ids: [jobId] },
        { using: IMPORT_USING, signal },
      );
      const found = response.list?.find((job) => job.id === jobId);
      return found ? toState(found) : null;
    },
    async destroy(jobId, signal) {
      const { client, accountId } = await session();
      await client.call(
        "Import/set",
        { accountId, destroy: [jobId] },
        { using: IMPORT_USING, signal },
      );
    },
  };
}

async function defaultSession(): Promise<ImportJmapSession> {
  const drive = await driveJmapSession();
  let accountId = drive.accountId;
  try {
    accountId = drive.client.primaryAccountId(IMPORT_CAPABILITY);
  } catch {
    // The server does not advertise the capability: the calls answer for themselves.
  }
  return { client: drive.client, accountId };
}
