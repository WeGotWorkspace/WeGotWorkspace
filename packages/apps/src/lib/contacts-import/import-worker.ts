/// <reference lib="webworker" />
/** Spike: parses a vCard file off the main thread; see `vcard-parse-run.ts`. */
import { runVcardParse, type WorkerOut } from "./vcard-parse-run";

export type { WorkerItem, WorkerOut } from "./vcard-parse-run";
export type WorkerIn =
  { type: "start"; file?: File; text?: string; chunkSize: number } | { type: "ack" };

let resolveAck: (() => void) | null = null;

self.onmessage = async (event: MessageEvent<WorkerIn>) => {
  const message = event.data;
  if (message.type === "ack") {
    resolveAck?.();
    resolveAck = null;
    return;
  }
  await runVcardParse(
    { text: message.text, file: message.file },
    message.chunkSize,
    (m: WorkerOut) => {
      (self as unknown as Worker).postMessage(m);
      return new Promise<void>((resolve) => {
        resolveAck = resolve;
      });
    },
  );
};
