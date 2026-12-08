// @vitest-environment node
import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contactsCardsTable } from "@/lib/offline/contacts/contacts-schema";
import { CONTACTS_DOMAIN } from "@/lib/offline/contacts/contacts-schema";
import { importReport } from "@/lib/local-import/report";
import { importStatusLabel } from "@/lib/local-import/status";
import { dbFor, contactsImportStore, readImportRecord } from "./import-record";
import { finishImportIfDrained, sendCreateBatch } from "./batch-send";
import { startLocalImport } from "./local-import";

const setContactCards = vi.fn();
const sessionLimit = vi.hoisted(() => ({ maxSizeRequest: 2_000_000 as number | null }));
vi.mock("@/lib/api/wgw/contacts", () => ({
  connectedContacts: async () => ({ contacts: { setContactCards }, accountId: "acc" }),
  contactsJmapClient: () => ({
    isConnected: sessionLimit.maxSizeRequest !== null,
    session: {
      capabilities: {
        "urn:ietf:params:jmap:core": { maxSizeRequest: sessionLimit.maxSizeRequest },
      },
    },
  }),
}));
vi.mock("@/lib/offline/contacts/contacts-hybrid-operations", () => ({
  getContactsSyncRunner: () => ({
    flushAfterWrite: async () => undefined,
    flush: async () => undefined,
  }),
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
  sessionLimit.maxSizeRequest = 2_000_000;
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
    expect(record.phase).toBe("incomplete");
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

  it("caps a chunk by serialized size, read from the session, not only by count", async () => {
    const photo = "A".repeat(60_000); // ~60 KB per card
    const file = Array.from({ length: 40 }, (_v, i) => card(`p${i}`, `NOTE:${photo}`)).join("\r\n");
    sessionLimit.maxSizeRequest = 500_000; // budget 400 KB: at most 6 such cards per request
    await startLocalImport({ username, text: file, addressBookId: book });
    const rows = await dbFor(username).outbox.toArray();
    expect(rows.length).toBeGreaterThan(5);
    const perRow = rows.map((r) => (JSON.parse(r.payload) as { ids: string[] }).ids.length);
    expect(Math.max(...perRow)).toBeLessThanOrEqual(6);
    expect(perRow.reduce((a, b) => a + b, 0)).toBe(40);
  });

  it("puts a card bigger than the whole limit alone in its own request", async () => {
    const huge = "B".repeat(300_000);
    const file = [card("s1"), card("big", `NOTE:${huge}`), card("s2")].join("\r\n");
    sessionLimit.maxSizeRequest = 200_000;
    await startLocalImport({ username, text: file, addressBookId: book });
    const sizes = (await dbFor(username).outbox.toArray())
      .map((r) => (JSON.parse(r.payload) as { ids: string[] }).ids.length)
      .sort();
    expect(sizes).toEqual([1, 1, 1]);
  });

  it("a request the server refuses for good ends the import as incomplete and drops the row", async () => {
    const db = dbFor(username);
    await startLocalImport({
      username,
      text: [card("a"), card("b")].join("\r\n"),
      addressBookId: book,
    });
    const [row] = await db.outbox.toArray();
    setContactCards.mockRejectedValue(
      Object.assign(new Error("too large"), {
        status: 413,
        problemType: "urn:ietf:params:jmap:error:limit",
      }),
    );
    await sendCreateBatch(username, row!); // settles, does not throw
    await finishImportIfDrained(username);
    expect(await db.outbox.toArray()).toHaveLength(0);
    const record = (await readImportRecord(username))!;
    expect(record).toMatchObject({ failedServer: 2, synced: 0, phase: "done" });
    expect(importReport(record).refusedByServer).toBe(2);
    const stored = await contactsCardsTable(db).toArray();
    expect(stored.every((r) => r.syncError?.startsWith("limit"))).toBe(true);
    expect(importReport(record).allConfirmed).toBe(false);
  });

  it("a 401 (expired session) keeps the row and the cards untouched, for a retry after sign-in", async () => {
    const db = dbFor(username);
    await startLocalImport({ username, text: card("a"), addressBookId: book });
    const [row] = await db.outbox.toArray();
    setContactCards.mockRejectedValue(Object.assign(new Error("unauthorized"), { status: 401 }));
    await expect(sendCreateBatch(username, row!)).rejects.toThrow("unauthorized");
    expect(await db.outbox.toArray()).toHaveLength(1);
    const stored = await contactsCardsTable(db).toArray();
    expect(stored.every((r) => r.pendingSync && !r.syncError)).toBe(true);
    expect((await readImportRecord(username))!.failedServer).toBe(0);
  });

  it("a transient failure (429/5xx/offline) keeps the row queued for a retry", async () => {
    const db = dbFor(username);
    await startLocalImport({ username, text: card("a"), addressBookId: book });
    const [row] = await db.outbox.toArray();
    setContactCards.mockRejectedValue(Object.assign(new Error("busy"), { status: 503 }));
    await expect(sendCreateBatch(username, row!)).rejects.toThrow("busy");
    expect(await db.outbox.toArray()).toHaveLength(1);
    setContactCards.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(sendCreateBatch(username, row!)).rejects.toThrow();
    expect(await db.outbox.toArray()).toHaveLength(1);
  });

  it("a resume while still saving does not count the cards of the first pass again", async () => {
    const db = dbFor(username);
    const file = [card("a"), card("b"), "BEGIN:VCARD\r\nUID:cut\r\nFN:Cut"].join("\r\n");
    const first = await startLocalImport({ username, text: file, addressBookId: book });
    await db.meta.put({
      key: contactsImportStore.recordKey,
      value: JSON.stringify({ ...first, phase: "saving" }),
    });
    const again = await startLocalImport({
      username,
      text: file,
      addressBookId: book,
      recordId: first.id,
    });
    expect(again).toMatchObject({ saved: 2, failedLocal: 1, skipped: 0, total: 3 });
    expect(importReport(again).addsUp).toBe(true);
    expect(await db.outbox.toArray()).toHaveLength(1);
  });

  describe("a row that splits into several requests", () => {
    const setup = async () => {
      const db = dbFor(username);
      const photo = "A".repeat(60_000);
      const file = [card("a", `NOTE:${photo}`), card("b", `NOTE:${photo}`)].join("\r\n");
      await startLocalImport({ username, text: file, addressBookId: book });
      const [row] = await db.outbox.toArray();
      const ids = (JSON.parse(row!.payload) as { ids: string[] }).ids;
      expect(ids).toHaveLength(2);
      sessionLimit.maxSizeRequest = 100_000; // budget 80 KB: one card per request
      return { db, row: row!, ids };
    };

    it("keeps only the unsent id on the row after a transient failure", async () => {
      const { db, row, ids } = await setup();
      setContactCards
        .mockResolvedValueOnce({ created: { [ids[0]!]: { id: "srv-a" } } })
        .mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 503 }));
      await expect(sendCreateBatch(username, row)).rejects.toThrow("busy");
      const [left] = await db.outbox.toArray();
      expect((JSON.parse(left!.payload) as { ids: string[] }).ids).toEqual([ids[1]]);
      const stored = await contactsCardsTable(db).toArray();
      expect(stored.map((r) => r.id).sort()).toEqual(["srv-a", ids[1]].sort());
    });

    it("refuses only the unsent id after a permanent refusal", async () => {
      const { db, row, ids } = await setup();
      setContactCards
        .mockResolvedValueOnce({ created: { [ids[0]!]: { id: "srv-a" } } })
        .mockRejectedValueOnce(
          Object.assign(new Error("too large"), {
            status: 413,
            problemType: "urn:ietf:params:jmap:error:limit",
          }),
        );
      await sendCreateBatch(username, row);
      expect(await db.outbox.toArray()).toHaveLength(0);
      const stored = await contactsCardsTable(db).toArray();
      expect(stored.find((r) => r.id === "srv-a")!.syncError).toBeUndefined();
      expect(stored.find((r) => r.id === ids[1])!.syncError).toMatch(/^limit/);
      expect(await readImportRecord(username)).toMatchObject({ synced: 1, failedServer: 1 });
    });
  });
});
