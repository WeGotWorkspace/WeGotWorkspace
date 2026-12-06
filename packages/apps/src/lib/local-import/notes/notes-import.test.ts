import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notesNotesTable, NOTES_DOMAIN } from "@/lib/offline/notes/notes-schema";
import { dbFor } from "../import-store";
import { finishIfDrained, importDrained } from "../commit-chunk";
import { importStatusLabel } from "../status";
import {
  OP_UPLOAD_NOTE_IMAGES,
  runNoteImageJob,
  chunkNotes,
  noteUidFor,
  notesImportStore,
  parseNoteFile,
  saveNoteChunk,
  sendNotesCreateBatch,
} from "./notes-import";

const setNotes = vi.fn();
vi.mock("@/lib/api/wgw/notes-jmap", () => ({
  notesJmapClient: () => ({
    isConnected: true,
    connect: async () => undefined,
    primaryAccountId: () => "acc",
  }),
}));
vi.mock("@/lib/jmap-client/notes/JmapNotesClient", () => ({
  JmapNotesClient: class {
    setNotes = setNotes;
  },
}));
vi.mock("@/lib/offline/core/background-sync-pacer", () => ({
  backgroundSyncPacer: () => ({
    acquire: async () => undefined,
    reportSuccess: () => undefined,
    reportRateLimited: () => undefined,
  }),
  isRateLimitedError: () => false,
  retryAfterMsFromError: () => 0,
}));

const username = "notes-import-user";
const notebook = { id: "nb1", name: "Imports" };
const files = Array.from({ length: 450 }, (_v, i) => ({
  name: `note-${i}.md`,
  text: `# Note ${i}\n\nBody ${i} ![pic](data:image/png;base64,AAAA)\n`,
}));

async function runImport(list = files) {
  const db = dbFor(username);
  const notes = list.map((f) => parseNoteFile(f, notebook));
  const chunks = chunkNotes(notes);
  await db.meta.put({
    key: notesImportStore.recordKey,
    value: JSON.stringify(notesImportStore.emptyRecord("imp1", "batch", notebook.id, notes.length)),
  });
  const seen = new Set<string>();
  let first = true;
  for (const c of chunks) {
    await saveNoteChunk({ username, importId: "imp1", notes: c, seen, first });
    first = false;
  }
  await db.transaction("rw", db.meta, () =>
    notesImportStore.bumpRecord(db, (r) => {
      r.phase = "syncing";
    }),
  );
  return chunks.length;
}

beforeEach(async () => {
  setNotes.mockReset();
  const db = dbFor(username);
  await db.outbox.clear();
  await db.meta.clear();
  await notesNotesTable(db).clear();
});

describe("Notes on the shared local-first import seams", () => {
  it("saves notes as pendingSync rows and one outbox row per chunk", async () => {
    const chunks = await runImport();
    const db = dbFor(username);
    expect(chunks).toBe(3); // 450 notes, 200 per request
    expect((await notesNotesTable(db).toArray()).every((r) => r.pendingSync)).toBe(true);
    expect(await notesNotesTable(db).count()).toBe(450);
    const rows = await db.outbox
      .where("domain")
      .equals(NOTES_DOMAIN)
      .filter((r) => r.op === "createBatch")
      .toArray();
    expect(rows.map((r) => r.op)).toEqual(["createBatch", "createBatch", "createBatch"]);
    const record = (await notesImportStore.readImportRecord(username))!;
    expect(record.saved).toBe(450);
    expect(importStatusLabel(record, true)).toBe("Syncing 0 of 450");
  });

  it("sends a batch, counts created / already there / refused, and finishes when drained", async () => {
    await runImport(files.slice(0, 5));
    const db = dbFor(username);
    const [row] = await db.outbox
      .where("domain")
      .equals(NOTES_DOMAIN)
      .filter((r) => r.op === "createBatch")
      .toArray();
    const ids = (JSON.parse(row.payload) as { ids: string[] }).ids;
    setNotes.mockResolvedValue({
      created: { [ids[0]]: { id: "srv-1" }, [ids[1]]: { id: "srv-2" } },
      notCreated: {
        [ids[2]]: {
          type: "invalidProperties",
          properties: [],
          description: "A contact with this UID already exists in this address book.",
        },
        [ids[3]]: { type: "invalidProperties", description: "body too large" },
        [ids[4]]: { type: "alreadyExists" },
      },
    });
    await sendNotesCreateBatch(username, row);
    const record = (await notesImportStore.readImportRecord(username))!;
    expect(record).toMatchObject({ synced: 4, alreadyOnServer: 2, failedServer: 1 });
    const left = await notesNotesTable(db).toArray();
    expect(left.map((r) => r.id).sort()).toEqual([ids[3], "srv-1", "srv-2"].sort());
    expect((left.find((r) => r.id === ids[3]) as { syncError?: string }).syncError).toContain(
      "invalidProperties",
    );
    expect(await importDrained(db, NOTES_DOMAIN)).toBe(true);
    await finishIfDrained(db, notesImportStore, NOTES_DOMAIN, username);
    expect((await notesImportStore.readImportRecord(username))!.phase).toBe("done");
  });

  it("a second import of the same files adds nothing locally (same UIDs)", async () => {
    await runImport(files.slice(0, 20));
    const before = await notesNotesTable(dbFor(username)).count();
    const db = dbFor(username);
    const seen = new Set((await notesNotesTable(db).toArray()).map((r) => r.id));
    const notes = files.slice(0, 20).map((f) => parseNoteFile(f, notebook));
    await saveNoteChunk({ username, importId: "imp1", notes, seen, first: false });
    expect(await notesNotesTable(db).count()).toBe(before);
    expect((await notesImportStore.readImportRecord(username))!.skipped).toBe(20);
    expect(noteUidFor(files[0])).toBe(noteUidFor({ ...files[0] }));
  });

  it("an oversize note becomes a failed local note and is not queued", async () => {
    const huge = { name: "huge.md", text: `# Huge\n\n${"x".repeat(2 * 1024 * 1024 + 10)}` };
    await runImport([huge, files[0]]);
    const record = (await notesImportStore.readImportRecord(username))!;
    expect(record).toMatchObject({ saved: 1, failedLocal: 1 });
  });

  it("keeps each request under the size budget", () => {
    const big = Array.from({ length: 10 }, (_v, i) =>
      parseNoteFile({ name: `b${i}.md`, text: `# B${i}\n\n${"y".repeat(400_000)}` }, notebook),
    );
    expect(chunkNotes(big).map((c) => c.length)).toEqual([3, 3, 3, 1]);
  });

  it("offline: keeps alt text, queues an image job, swaps in the images later without clobbering edits", async () => {
    await runImport(files.slice(0, 2));
    const db = dbFor(username);
    const jobs = await db.outbox
      .where("domain")
      .equals(NOTES_DOMAIN)
      .filter((r) => r.op === OP_UPLOAD_NOTE_IMAGES)
      .toArray();
    expect(jobs).toHaveLength(2);
    const stored = JSON.parse((await notesNotesTable(db).toArray())[0].data) as { body: string[] };
    expect(stored.body.join("\n")).toContain("pic"); // alt text, no image upload needed offline
    const job = JSON.parse(jobs[0].payload) as { localBody: string };
    const upload = vi.fn(async () => "drive:fn-abc");
    const writeBody = vi.fn(async (_id: string, _body: string) => undefined);
    const deps = { upload, writeBody, readBody: async () => job.localBody };
    expect(await runNoteImageJob(username, jobs[0], deps, (id) => id)).toBe("done");
    expect(writeBody.mock.calls[0][1]).toContain("![pic](drive:fn-abc)");
    const edited = {
      upload,
      writeBody: vi.fn(async (_id: string, _body: string) => undefined),
      readBody: async () => "changed by a person",
    };
    expect(await runNoteImageJob(username, jobs[1], edited, (id) => id)).toBe("kept-edited");
    expect(edited.writeBody).not.toHaveBeenCalled();
  });
});
