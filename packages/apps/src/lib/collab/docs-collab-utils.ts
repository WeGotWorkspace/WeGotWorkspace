import { ApiError } from "@/lib/api/api-error";
import { docsEditorFormatFromFileName } from "@/lib/files/docs-editor-format";
import type { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import type { TextEditorContentFormat } from "@/lib/files/text-content-format";
import { isTextFieldsDoc, isTextFieldsEmpty } from "./docs-collab-text-fields-shape";
import { collabShapeOf, shapeHolding } from "./collab-document-shape";

/** Origin of an update another tab of this browser sent over the BroadcastChannel. */
export const BC_TAB_ORIGIN = "bc-tab";
export const MESH_ORIGIN = "mesh";
export const SEED_ORIGIN = "seed";
export const SERVER_ORIGIN = "server";
export const IDB_ORIGIN = "idb";

const REMOTE_UPDATE_ORIGINS = new Set<string>([
  MESH_ORIGIN,
  BC_TAB_ORIGIN,
  SEED_ORIGIN,
  SERVER_ORIGIN,
  IDB_ORIGIN,
]);

const COLORS = [
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#ca8a04",
  "#9333ea",
  "#0891b2",
  "#db2777",
  "#ea580c",
];

export function colorForName(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return COLORS[Math.abs(hash) % COLORS.length]!;
}

/**
 * Black or white, whichever contrasts more with a `#rgb` / `#rrggbb` color
 * (alpha ignored). Name tags in a collaborator color use it for their text.
 */
export function readableTextColorOn(hex: string): "#000000" | "#ffffff" {
  const background = relativeLuminance(hex);
  const onBlack = (background + 0.05) / 0.05;
  const onWhite = 1.05 / (background + 0.05);
  return onBlack >= onWhite ? "#000000" : "#ffffff";
}

function relativeLuminance(hex: string): number {
  const digits = hex.replace(/^#/, "");
  const short = digits.length <= 4;
  const channels = [0, 1, 2].map((index) => {
    const pair = short ? digits[index]!.repeat(2) : digits.slice(index * 2, index * 2 + 2);
    const value = (parseInt(pair, 16) || 0) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

/**
 * Carries the HTTP status alongside the message. The server reports a refused
 * save as `precondition_failed`, which leaves no status in the parsed message.
 */
export class CollabHttpError extends ApiError {
  /** From `Retry-After` on a 429, so background sync can wait that long. */
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number, retryAfterMs: number | null = null, code?: string) {
    super(message, status, code);
    this.name = "CollabHttpError";
    this.retryAfterMs = retryAfterMs;
  }
}

export function collabErrorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = /\((\d{3})\)/.exec(message);
  return match ? Number(match[1]) : undefined;
}

/** 412 / If-Match — do not silent-seed an empty Y.Doc (Notes Decision 6). */
export function isCollabPreconditionFailed(error: unknown): boolean {
  if (collabErrorStatus(error) === 412) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /precondition failed/i.test(message);
}

/** 404 — the document was deleted or is out of reach. Stop retrying and keep the local copy. */
export function isCollabDocumentGoneError(error: unknown): boolean {
  return collabErrorStatus(error) === 404;
}

/**
 * Tell the host first. A host that resolves `true` found the document elsewhere
 * (Docs looks its id up again, #1751), so the "gone" notice stays hidden.
 */
export function notifyDocumentGone(
  host: (() => void | Promise<boolean>) | undefined,
  report: () => void,
): void {
  const answer = host?.();
  if (!(answer instanceof Promise)) {
    report();
    return;
  }
  void answer
    .catch(() => false)
    .then((moved) => {
      if (!moved) report();
    });
}

/**
 * 409 `external_write` — the stored text changed outside the app and this
 * save did not name the text it saw. Reloading the state does not resolve
 * it; a person chooses.
 */
export function isExternalWriteRefusal(error: unknown): boolean {
  if (collabErrorStatus(error) !== 409) return false;
  // A log route (#2446) answers problem details: the code may not be in the message.
  if ((error as { code?: unknown }).code === "external_write") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /external_write/.test(message);
}

/**
 * 409 `note_archived` — the note was archived and takes no changes until it
 * is restored (#1535). Reloading does not resolve it; archive wins.
 */
export function isArchivedRefusal(error: unknown): boolean {
  if (collabErrorStatus(error) !== 409) return false;
  // A log route (#2446) answers problem details: the code may not be in the message.
  if ((error as { code?: unknown }).code === "note_archived") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /note_archived/.test(message);
}

/**
 * 409 `epoch_changed` — the save names an old epoch. Merging the server snapshot into the
 * document would keep what the epoch change dropped; the restore re-reads and applies again.
 */
export function isEpochChangedRefusal(error: unknown): boolean {
  if (collabErrorStatus(error) !== 409) return false;
  if ((error as { code?: unknown }).code === "epoch_changed") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /epoch_changed/.test(message);
}

/** 409 / 412 / 428 — the stored document moved on; reload, merge, and save again. */
export function isServerDivergenceError(error: unknown): boolean {
  if (isExternalWriteRefusal(error) || isArchivedRefusal(error) || isEpochChangedRefusal(error))
    return false;
  const status = collabErrorStatus(error);
  if (status === 409 || status === 412 || status === 428) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /precondition[ _](failed|required)/i.test(message);
}

/** 413 / markdown cap — permanent; do not exponential-backoff. */
export function isCollabPayloadTooLarge(error: unknown): boolean {
  if (collabErrorStatus(error) === 413) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /markdown_too_large/i.test(message);
}

export function isYDocEmpty(doc: Y.Doc): boolean {
  // A text-fields document has no `default` fragment, and asking must not create one.
  if (isTextFieldsDoc(doc)) return isTextFieldsEmpty(doc);
  // A registered shape (Sheets: YCSV) has no `default` fragment either.
  // A `.csv` room Docs edited before Sheets took it over holds only the editor fragment: it is
  // read the way the editor wrote it, never as an empty spreadsheet.
  const shape = shapeHolding(collabShapeOf(doc), doc);
  if (shape) return shape.isEmpty(doc);
  return doc.getXmlFragment("default").length === 0;
}

/** The caller's format when it gives one; otherwise the room's file name decides. */
export function collabFormatForUrls(
  urls: { room?: string; documentFormat?: TextEditorContentFormat } | undefined,
): TextEditorContentFormat {
  return urls?.documentFormat ?? collabDocumentFormat(urls?.room);
}

export function collabDocumentFormat(room: string | undefined): TextEditorContentFormat {
  const fileName = room?.split("/").pop() ?? "";
  const format = docsEditorFormatFromFileName(fileName);
  return format === "markdown" ? "markdown" : "text";
}

export function isRemoteUpdateOrigin(
  origin: unknown,
  persistence: IndexeddbPersistence | null,
): boolean {
  if (typeof origin === "string" && REMOTE_UPDATE_ORIGINS.has(origin)) return true;
  if (origin === persistence) return true;
  return false;
}

/** FNV-1a, 32-bit. Stable across clients and releases — seeding depends on it. */
export function hash32(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function docSignature(markdown: string, ydoc: Y.Doc): string {
  const vectorHex = bytesToHex(Y.encodeStateVector(ydoc));
  const markdownHash = hash32(markdown).toString(16);
  return `${markdown.length}:${markdownHash}:${vectorHex}`;
}
