import { offlineAccountKeyFromUsername, offlineDbForAccount } from "@/lib/offline/core/offline-db";
import { MockImportServer } from "@/lib/offline/import/import-client-mock";
import { importBlobsTable, importJobsTable } from "@/lib/offline/import/import-schema";
import type { SendDriveUploadInput } from "@/lib/offline/drive/upload/drive-upload-chunked";

export const IMPORT_TEST_USER = "ada";

export function importTestDb() {
  return offlineDbForAccount(offlineAccountKeyFromUsername(IMPORT_TEST_USER));
}

export async function clearImportTestDb(): Promise<void> {
  const db = importTestDb();
  await Promise.all([importJobsTable(db).clear(), importBlobsTable(db).clear()]);
}

/** A vCard file with `count` cards. */
export function vcardFile(count: number, name = "contacts.vcf"): File {
  const cards = Array.from(
    { length: count },
    (_, i) => `BEGIN:VCARD\nVERSION:4.0\nFN:Person ${i}\nEND:VCARD\n`,
  );
  return new File([cards.join("")], name, { type: "text/vcard" });
}

/**
 * A stand-in for Drive's chunked upload: sends the file in parts of
 * `partBytes`, stores progress with `save` after each, and registers the
 * finished blob on the mock server with one item per card. `failAfterParts`
 * drops the connection once that many parts are sent (a reload or a hiccup).
 */
export class FakeChunkedSend {
  partBytes = 40;
  failAfterParts = Infinity;
  /** Called after every part is stored; a test closes the tab here. */
  afterPart: ((partsSent: number) => void) | undefined;
  /** Offsets of every part sent, across calls. */
  readonly partsSent: number[] = [];
  calls = 0;
  /** Items the file holds; read from the cards when unset (jsdom Blobs cannot be read back). */
  items: number | undefined;
  private blobCount = 0;

  constructor(private readonly server: MockImportServer) {}

  readonly send = async (input: SendDriveUploadInput): Promise<string> => {
    this.calls += 1;
    const state = input.state
      ? { ...input.state, parts: [...input.state.parts] }
      : { partSize: this.partBytes, parts: [], appendedParts: 0 };
    if (state.blobId) return state.blobId;
    // jsdom hands back a structured clone, not a Blob: fail instead of looping.
    if (typeof input.blob.size !== "number") throw new Error("The stored file is not a Blob.");
    let sent = 0;
    for (;;) {
      const last = state.parts.at(-1);
      const offset = last ? last.offset + last.length : 0;
      if (offset >= input.blob.size) break;
      if (input.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (sent >= this.failAfterParts) throw new TypeError("Failed to fetch");
      const length = Math.min(this.partBytes, input.blob.size - offset);
      state.parts.push({ offset, length, blobId: `part-${offset}` });
      this.partsSent.push(offset);
      sent += 1;
      await input.save({
        state: { ...state, parts: [...state.parts] },
        bytesDone: offset + length,
      });
      this.afterPart?.(sent);
    }
    const items = this.items ?? (await input.blob.text()).split("BEGIN:VCARD").length - 1;
    const blobId = `blob-${++this.blobCount}`;
    this.server.addBlob(blobId, items);
    state.blobId = blobId;
    await input.save({ state: { ...state, parts: [...state.parts] }, bytesDone: input.blob.size });
    return blobId;
  };
}

export const noPacer = {
  acquire: async () => undefined,
  reportRateLimited: () => undefined,
  reportSuccess: () => undefined,
};
