/**
 * Spike: Notes as the thin second domain on the shared seams. Only the four
 * Notes-specific parts live here: (a) Markdown text -> local notes (the existing
 * browser parser), (c) the `Note/set` batch sender, and the row shape. The
 * writer, record, pacing, settle and chip are the shared ones.
 */
import {
  parseMarkdownNote,
  utf8ByteLength,
  NOTE_BODY_MAX_BYTES,
  finalizeImportedBody,
} from "@/notes-core/src/notes-markdown-import";
import { notesJmapClient } from "@/lib/api/wgw/notes-jmap";
import { JmapNotesClient } from "@/lib/jmap-client/notes/JmapNotesClient";
import {
  notesNotesTable,
  NOTES_DOMAIN,
  type OfflineNoteRow,
} from "@/lib/offline/notes/notes-schema";
import type { Note } from "@/lib/models/note";
import { sha256Bytes } from "@/lib/contacts-import/sha256";
import { commitChunk, settleBatch } from "../commit-chunk";
import { createImportStore, dbFor } from "../import-store";
import { sendPaced } from "../paced-set";
import {
  isAlreadyExistsError,
  OUTBOX_CREATE_BATCH,
  type CreateBatchPayload,
  type SetOutcome,
} from "../types";
import type { OfflineOutboxRow } from "@/lib/offline/core/types";
import type { OutboxRowLike } from "./outbox-row";

export const notesImportStore = createImportStore("notes");

/** A request budget: Note/set bodies travel inline, the server caps a request at ~2 MB. */
export const NOTES_BATCH_MAX_BYTES = 1_500_000;
export const NOTES_BATCH_MAX_NOTES = 200;

export type NoteImportFile = { name: string; text: string };

/** Same file name + text -> same UID, so importing twice adds nothing (server answers `alreadyExists`). */
export function noteUidFor(file: NoteImportFile): string {
  const h = sha256Bytes(`${file.name}\0${file.text}`).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const hex = Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Follow-up job: images are uploaded to Drive when online, then the alt-text placeholders become `![alt](drive:…)`. */
export const OP_UPLOAD_NOTE_IMAGES = "uploadNoteImages";
export type NoteImageJob = {
  noteId: string;
  /** Body with one placeholder per image (see `finalizeImportedBody`). */
  parsedBody: string;
  /** The body the note was created with (alt text in place of the images); the swap only happens if the note still has it. */
  localBody: string;
  images: Array<{ alt: string; mimeType: string | null; base64: string | null }>;
};

type LocalNote = Note & { importError?: string; imageJob?: NoteImageJob };

/** Seam (a): Markdown text -> one local note. Images are NOT uploaded (needs Drive, so a connection); alt text stays. */
export function parseNoteFile(
  file: NoteImportFile,
  notebook: { id: string; name: string },
): LocalNote {
  const parsed = parseMarkdownNote(file.text, file.name);
  const body = finalizeImportedBody(
    parsed,
    parsed.images.map(() => null),
  );
  const paragraphs = body.split(/\n{2,}/);
  const bytes = utf8ByteLength(body);
  const note: LocalNote = {
    id: noteUidFor(file),
    title: parsed.title,
    notebookId: notebook.id,
    notebook: notebook.name,
    category: "Note",
    date: new Date().toISOString(),
    excerpt: body.slice(0, 140),
    body: paragraphs,
    tags: parsed.tags,
    wordCount: body.split(/\s+/).filter(Boolean).length,
    createPending: true,
  };
  if (bytes > NOTE_BODY_MAX_BYTES) note.importError = "payload_too_large";
  if (parsed.images.length > 0) {
    note.imageJob = {
      noteId: note.id,
      parsedBody: parsed.body,
      localBody: body,
      images: parsed.images,
    };
  }
  return note;
}

/** Splits parsed notes into chunks that fit one `Note/set` request (count and bytes). */
export function chunkNotes(notes: LocalNote[]): LocalNote[][] {
  const chunks: LocalNote[][] = [];
  let cur: LocalNote[] = [];
  let bytes = 0;
  for (const n of notes) {
    const size = utf8ByteLength(n.body.join("\n\n")) + 512;
    if (
      cur.length &&
      (cur.length >= NOTES_BATCH_MAX_NOTES || bytes + size > NOTES_BATCH_MAX_BYTES)
    ) {
      chunks.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(n);
    bytes += size;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/** Seam (b) for Notes: the shared `commitChunk` over `notes_notes`. Returns the chunk's outbox ids. */
export async function saveNoteChunk(args: {
  username: string;
  importId: string;
  notes: LocalNote[];
  seen: Set<string>;
  first: boolean;
}): Promise<void> {
  const db = dbFor(args.username);
  const counters = { skipped: 0, failedLocal: 0 };
  const rows: OfflineNoteRow[] = [];
  const sendIds: string[] = [];
  const jobs: OfflineOutboxRow[] = [];
  for (const n of args.notes) {
    if (args.seen.has(n.id)) {
      counters.skipped += 1;
      continue;
    }
    args.seen.add(n.id);
    const { importError, imageJob, ...clean } = n;
    if (imageJob && !importError) {
      jobs.push({
        id: crypto.randomUUID(),
        domain: NOTES_DOMAIN,
        op: OP_UPLOAD_NOTE_IMAGES,
        payload: JSON.stringify(imageJob),
        // After the create batch: ordering is by createdAt.
        createdAt: Date.now() + 1,
        retries: 0,
      });
    }
    rows.push({
      id: n.id,
      notebookId: n.notebook,
      data: JSON.stringify(clean),
      pendingSync: true,
      updatedAt: Date.now(),
      ...(importError ? { syncError: importError } : {}),
    } as OfflineNoteRow);
    if (importError) counters.failedLocal += 1;
    else sendIds.push(n.id);
  }
  await commitChunk({
    db,
    store: notesImportStore,
    table: notesNotesTable(db),
    outboxDomain: NOTES_DOMAIN,
    importId: args.importId,
    rows,
    sendIds,
    counters,
    first: args.first,
    extraOutbox: jobs,
  });
}

type SetErrors = Record<string, import("@/lib/local-import/types").SetErrorLike> | undefined;

/** Seam (c): one outbox `createBatch` row -> one paced `Note/set`. */
export async function sendNotesCreateBatch(username: string, row: OutboxRowLike): Promise<void> {
  const db = dbFor(username);
  const table = notesNotesTable(db);
  const payload = JSON.parse(row.payload) as CreateBatchPayload;
  const localRows = (await table.bulkGet(payload.ids)).filter((r): r is OfflineNoteRow =>
    Boolean(r),
  );
  if (localRows.length === 0) {
    await db.outbox.delete(row.id);
    return;
  }
  const create: Record<string, unknown> = {};
  const notes = new Map<string, Note>();
  for (const r of localRows) {
    const note = JSON.parse(r.data) as Note;
    notes.set(r.id, note);
    create[r.id] = {
      uid: note.id,
      notebookId: note.notebookId,
      title: note.title ?? null,
      body: note.body.join("\n\n"),
      categories: note.tags,
    };
  }
  const { value } = await sendPaced(async () => {
    const client = notesJmapClient();
    if (!client.isConnected) await client.connect();
    return (await new JmapNotesClient(client).setNotes({
      accountId: client.primaryAccountId(),
      create: create as never,
    })) as unknown as {
      created?: Record<string, { id?: string; state?: string }>;
      notCreated?: SetErrors;
    };
  });
  await settleBatch<OfflineNoteRow>({
    db,
    store: notesImportStore,
    table,
    outboxRowId: row.id,
    rows: localRows,
    outcome: (r): SetOutcome => {
      const made = value.created?.[r.id];
      const err = value.notCreated?.[r.id];
      if (made?.id) return { kind: "created", serverId: made.id };
      if (isAlreadyExistsError(err)) return { kind: "alreadyExists" };
      return {
        kind: "refused",
        reason: `${err?.type ?? "unknown"}: ${err?.description ?? ""}`.slice(0, 200),
      };
    },
    onCreated: (r, serverId) => {
      const note = { ...notes.get(r.id)!, id: serverId };
      delete (note as Partial<Note>).createPending;
      return {
        id: serverId,
        notebookId: r.notebookId,
        data: JSON.stringify(note),
        pendingSync: false,
        updatedAt: Date.now(),
      };
    },
    onRefused: (r, reason) => ({ ...r, syncError: reason }) as OfflineNoteRow,
  });
}

export type NoteImageDeps = {
  /** Drive upload of one image (needs a connection); returns the `drive:` source. */
  upload: (
    noteId: string,
    file: { alt: string; mimeType: string; base64: string },
  ) => Promise<string>;
  /** The server's current body of the note. */
  readBody: (noteId: string) => Promise<string>;
  writeBody: (noteId: string, body: string) => Promise<void>;
};

/**
 * Working assumption (Wouter, via the lead): offline, the note is created with the
 * alt text; when online the images upload and replace the placeholders. Runs after
 * the create batch. Returns "kept-edited" when the person changed the body meanwhile
 * (then the images are not swapped in, to never overwrite their edit).
 */
export async function runNoteImageJob(
  username: string,
  row: OutboxRowLike,
  deps: NoteImageDeps,
  serverIdOf: (localId: string) => string,
): Promise<"done" | "kept-edited"> {
  const job = JSON.parse(row.payload) as NoteImageJob;
  const serverId = serverIdOf(job.noteId);
  const sources: Array<string | null> = [];
  for (const image of job.images) {
    if (!image.base64 || !image.mimeType) {
      sources.push(null);
      continue;
    }
    sources.push(
      await deps.upload(serverId, {
        alt: image.alt,
        mimeType: image.mimeType,
        base64: image.base64,
      }),
    );
  }
  let outcome: "done" | "kept-edited" = "done";
  if ((await deps.readBody(serverId)) === job.localBody) {
    await deps.writeBody(
      serverId,
      finalizeImportedBody({ body: job.parsedBody, images: job.images }, sources),
    );
  } else {
    outcome = "kept-edited";
  }
  await dbFor(username).outbox.delete(row.id);
  return outcome;
}

export { OUTBOX_CREATE_BATCH };
