// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contactsCardsTable } from "@/lib/offline/contacts/contacts-schema";
import { CONTACTS_DOMAIN } from "@/lib/offline/contacts/contacts-schema";
import { importReport } from "@/lib/local-import/report";
import { importStatusLabel } from "@/lib/local-import/status";
import { dbFor, contactsImportStore, readImportRecord } from "./import-record";
import { finishImportIfDrained, sendCreateBatch } from "./batch-send";
import { IMPORT_CHUNK_BYTES, splitChunk, startLocalImport } from "./local-import";
import { flushContactsOutbox } from "@/lib/offline/contacts/contacts-outbox-flush";
import { JmapRequestError } from "@/lib/jmap-client";
import type { WorkerItem } from "@/lib/local-import/vcard/vcard-parse-run";

const setContactCards = vi.fn();
vi.mock("@/lib/api/wgw/contacts", () => ({
  connectedContacts: async () => ({ contacts: { setContactCards }, accountId: "acc" }),
}));
vi.mock("@/lib/offline/contacts/contacts-hybrid-operations", () => ({
  getContactsSyncRunner: () => ({
    flushAfterWrite: async () => undefined,
    flush: async () => undefined,
  }),
}));
const pullAddressBookChanges = vi.fn(async () => undefined);
vi.mock("@/lib/api/wgw/contacts-sync", () => ({
  pullAddressBookChanges: (...a: unknown[]) =>
    (pullAddressBookChanges as never as (...x: unknown[]) => unknown)(...a),
  syncAllContactBooks: async () => undefined,
}));
vi.mock("@/lib/offline/contacts/contacts-offline-store", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  readContactsBootstrapFromCache: async () => ({ session: {}, data: { addressBooks: [] } }),
  readContactsColdDownload: async () => null,
  writeContactsBootstrapToCache: async () => undefined,
  readCachedAddressBooks: async () => [],
}));
vi.mock("@/lib/offline/core/browser-online", () => ({ readBrowserOnline: () => false }));
vi.mock("@/lib/offline/core/background-sync-pacer", () => ({
  backgroundSyncPacer: () => ({
    acquire: async () => undefined,
    reportSuccess: () => undefined,
    reportRateLimited: () => undefined,
  }),
  isRateLimitedError: () => false,
  retryAfterMsFromError: () => 0,
}));

const username = "import-report-user";
const book = "book1";
const card = (uid: string, ...lines: string[]) =>
  ["BEGIN:VCARD", "VERSION:3.0", `UID:${uid}`, `FN:Person ${uid}`, ...lines, "END:VCARD"].join(
    "\r\n",
  );

/** 4 good (one has an unknown property), 1 duplicate UID, 1 truncated, 1 stray, 1 too complex, 1 empty. */
const FILE = [
  "stray words",
  card("g1"),
  card("g2", "X-ONE:1"),
  card("g3"),
  card("g4"),
  card("g1"),
  "BEGIN:VCARD\r\nUID:cut\r\nFN:Cut",
  card("many", ...Array.from({ length: 600 }, (_v, i) => `X-FILL-${i}:v`)),
  "BEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD",
].join("\r\n");

beforeEach(async () => {
  setContactCards.mockReset();
  const db = dbFor(username);
  await db.outbox.clear();
  await db.meta.clear();
  await contactsCardsTable(db).clear();
});

describe("the import report", () => {
  it("counts everything in the file and the numbers add up before anything is sent", async () => {
    const record = await startLocalImport({
      username,
      text: FILE,
      addressBookId: book,
      chunkSize: 3,
    });
    const report = importReport(record);
    expect(report).toMatchObject({
      inFile: 9,
      saved: 4,
      duplicatesSkipped: 1,
      failed: 3,
      empty: 1,
      keptUnconverted: 1,
      addsUp: true,
      serverAnswered: false,
      allConfirmed: false,
    });
    expect(record.phase).toBe("syncing");
  });

  it("keeps unreadable cards as visible error cards that hold their source text", async () => {
    await startLocalImport({ username, text: FILE, addressBookId: book });
    const rows = await contactsCardsTable(dbFor(username)).toArray();
    const failed = rows.filter((r) => r.syncError);
    expect(failed.map((r) => r.syncError!.split(":")[0]).sort()).toEqual([
      "payload_too_complex",
      "stray_text",
      "truncated",
    ]);
    for (const row of failed) {
      expect(row.importSource).toBeTruthy();
      expect(row.pendingSync).toBe(true);
    }
    expect(failed.find((r) => r.syncError!.startsWith("truncated"))!.importSource).toContain(
      "FN:Cut",
    );
  });

  it("is done only when the server answered every card, and keeps the source until all are confirmed", async () => {
    const db = dbFor(username);
    await startLocalImport({ username, text: FILE, addressBookId: book });
    const outbox = await db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(await db.meta.get(contactsImportStore.sourceKey)).toBeUndefined(); // text input: no stored file

    // g1 created, g2 refused, g3 already there, g4 created
    const ids = (JSON.parse(outbox[0]!.payload) as { ids: string[] }).ids;
    expect(ids).toHaveLength(4);
    setContactCards.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => {
      const keys = Object.keys(create);
      return {
        created: { [keys[0]!]: { id: "srv-1" }, [keys[3]!]: { id: "srv-4" } },
        notCreated: {
          [keys[1]!]: { type: "invalidProperties", description: "bad" },
          [keys[2]!]: {
            type: "invalidProperties",
            properties: [],
            description: "A contact with this UID already exists in this address book.",
          },
        },
      };
    });
    await sendCreateBatch(username, outbox[0]!);
    await finishImportIfDrained(username);

    const record = (await readImportRecord(username))!;
    const report = importReport(record);
    expect(record.phase).toBe("done");
    expect(report).toMatchObject({
      saved: 4,
      confirmedOnServer: 3,
      refusedByServer: 1,
      addsUp: true,
      serverAnswered: true,
    });
    expect(report.allConfirmed).toBe(false); // failures remain, so the original is not released
    expect(importStatusLabel(record, true)).toContain("failed");
  });

  it("releases the saved source text only after every card is confirmed", async () => {
    const db = dbFor(username);
    const file = new File([[card("a"), card("b")].join("\r\n")], "two.vcf");
    await startLocalImport({ username, file, addressBookId: book });
    expect((await db.meta.get(contactsImportStore.sourceKey))?.value).toContain("UID:a");
    const [row] = await db.outbox.toArray();
    setContactCards.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
      created: Object.fromEntries(Object.keys(create).map((k, i) => [k, { id: `srv-${i}` }])),
    }));
    expect(importReport((await readImportRecord(username))!).allConfirmed).toBe(false);
    await sendCreateBatch(username, row!);
    await finishImportIfDrained(username);
    expect(importReport((await readImportRecord(username))!).allConfirmed).toBe(true);
    expect(await db.meta.get(contactsImportStore.sourceKey)).toBeUndefined();
  });

  it("never says done when the numbers do not add up", async () => {
    const db = dbFor(username);
    await startLocalImport({ username, text: card("a"), addressBookId: book });
    await db.outbox.clear(); // the queued batch vanished: nothing was answered
    await db.transaction("rw", db.meta, () =>
      contactsImportStore.bumpRecord(db, (r) => (r.phase = "syncing")),
    );
    await finishImportIfDrained(username);
    const record = (await readImportRecord(username))!;
    expect(record.phase).not.toBe("syncing");
    expect(importStatusLabel(record, true)).toContain("do not add up");
  });

  it("a Latin-1 file is imported with its text intact and the charset in the report", async () => {
    const bytes = Uint8Array.from([
      ...new TextEncoder().encode("BEGIN:VCARD\nVERSION:3.0\nUID:l1\nFN:Andr"),
      0xe9,
      ...new TextEncoder().encode("\nEND:VCARD\n"),
    ]);
    const record = await startLocalImport({
      username,
      file: new File([bytes], "old.vcf"),
      addressBookId: book,
    });
    expect(record.charset).toBe("windows-1252");
    const rows = await contactsCardsTable(dbFor(username)).toArray();
    expect(rows[0]!.data).toContain("André");
  });

  it("a second import of the same file adds nothing and is done at once", async () => {
    await startLocalImport({ username, text: card("a"), addressBookId: book });
    setContactCards.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
      created: Object.fromEntries(Object.keys(create).map((k) => [k, { id: "srv-a" }])),
    }));
    await sendCreateBatch(username, (await dbFor(username).outbox.toArray())[0]!);
    const again = await startLocalImport({ username, text: card("a"), addressBookId: book });
    expect(again).toMatchObject({ total: 1, saved: 0, skipped: 1, phase: "done" });
    expect(importReport(again).addsUp).toBe(true);
    expect(CONTACTS_DOMAIN).toBe("contacts");
  });

  it("caps a chunk by serialized size, so photo cards never exceed the request limit", () => {
    const photo = "data:image/jpeg;base64," + "A".repeat(540_000);
    const items = Array.from({ length: 6 }, (_v, i) => ({
      key: `k${i}`,
      uid: `k${i}`,
      card: { "@type": "Card", media: { p: { uri: photo } } },
    })) as unknown as WorkerItem[];
    const parts = splitChunk(items);
    expect(parts.flat()).toHaveLength(6);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(new TextEncoder().encode(JSON.stringify(part.map((i) => i.card))).length).toBeLessThan(
        IMPORT_CHUNK_BYTES + 1000,
      );
    }
  });

  it("a refused batch request ends the import with the cards refused and lets the pull run", async () => {
    const db = dbFor(username);
    await startLocalImport({ username, text: card("a"), addressBookId: book });
    setContactCards.mockRejectedValue(new JmapRequestError("too big", { status: 413 }));
    pullAddressBookChanges.mockClear();
    await flushContactsOutbox(username);
    expect(await db.outbox.toArray()).toHaveLength(0);
    const record = (await readImportRecord(username))!;
    expect(record.phase).not.toBe("syncing");
    expect(record.failedServer).toBe(1);
    const [row] = await contactsCardsTable(db).toArray();
    expect(row!.syncError).toContain("requestRefused");
    expect(pullAddressBookChanges).toHaveBeenCalled();
  });

  it("a batch that keeps failing transiently does not hold the pull", async () => {
    const db = dbFor(username);
    await startLocalImport({ username, text: card("a"), addressBookId: book });
    setContactCards.mockRejectedValue(new JmapRequestError("down", { status: 503 }));
    pullAddressBookChanges.mockClear();
    await flushContactsOutbox(username);
    expect(await db.outbox.toArray()).toHaveLength(1);
    expect(pullAddressBookChanges).toHaveBeenCalled();
  });
});
