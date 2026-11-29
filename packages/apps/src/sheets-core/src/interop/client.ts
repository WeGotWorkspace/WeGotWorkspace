import * as Y from "yjs";
import type { Issue } from "./a1";
import type { ImportError, ImportResult } from "./import";

export type InteropRequest =
  { kind: "import"; bytes: ArrayBuffer; name: string } | { kind: "xlsx"; state: Uint8Array };

export type InteropResponse =
  | { ok: true; kind: "import"; result: ImportResult }
  | { ok: true; kind: "xlsx"; bytes: Uint8Array; issues: Issue[] }
  | { ok: false; code: ImportError["code"]; message: string };

export class InteropFailure extends Error {
  constructor(readonly code: ImportError["code"]) {
    super(code);
  }
}

/** How long one import or export may take before its worker is stopped. */
export const INTEROP_TIMEOUT_MS = 120_000;

/** One worker per job: started on demand, ended when it answers or runs out of time. */
function run(request: InteropRequest, transfer: Transferable[]): Promise<InteropResponse> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./interop.worker", import.meta.url), { type: "module" });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new InteropFailure("too-slow"));
    }, INTEROP_TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent<InteropResponse>) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(event.data);
    };
    worker.onerror = (event) => {
      clearTimeout(timer);
      worker.terminate();
      reject(new Error(event.message || "interop worker failed"));
    };
    worker.postMessage(request, transfer);
  });
}

/** Read an XLSX, ODS or Numbers file into YCSV text and an import report. */
export async function importInWorker(file: File): Promise<ImportResult> {
  const bytes = await file.arrayBuffer();
  const response = await run({ kind: "import", bytes, name: file.name }, [bytes]);
  if (!response.ok) throw new InteropFailure(response.code);
  if (response.kind !== "import") throw new InteropFailure("unreadable");
  return response.result;
}

/** The workbook as XLSX bytes. */
export async function xlsxInWorker(doc: Y.Doc): Promise<Uint8Array> {
  const state = Y.encodeStateAsUpdate(doc);
  const response = await run({ kind: "xlsx", state }, [state.buffer]);
  if (!response.ok) throw new InteropFailure(response.code);
  if (response.kind !== "xlsx") throw new InteropFailure("unreadable");
  return response.bytes;
}

export const IMPORT_ACCEPT =
  ".xlsx,.xlsm,.ods,.numbers,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.oasis.opendocument.spreadsheet";
