/// <reference lib="webworker" />
import * as Y from "yjs";
import { docToXlsx } from "./export";
import { ImportError, importSpreadsheet } from "./import";
import type { InteropRequest, InteropResponse } from "./client";

/**
 * Import and XLSX export off the main thread (#2443, #2444): the libraries load here, a
 * large file parses here, and the worker ends after one job so its memory goes too.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<InteropRequest>) => {
  const request = event.data;
  let response: InteropResponse;
  try {
    if (request.kind === "import") {
      response = {
        ok: true,
        kind: "import",
        result: await importSpreadsheet(request.bytes, request.name),
      };
    } else {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, request.state);
      const { bytes, issues } = await docToXlsx(doc);
      doc.destroy();
      scope.postMessage({ ok: true, kind: "xlsx", bytes, issues } satisfies InteropResponse, [
        bytes.buffer,
      ]);
      return;
    }
  } catch (error) {
    response = {
      ok: false,
      code: error instanceof ImportError ? error.code : "unreadable",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  scope.postMessage(response);
};
