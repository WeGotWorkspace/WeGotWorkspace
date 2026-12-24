import type * as Y from "yjs";

/**
 * A document shape the shared collab session can carry besides the editor
 * fragment (Docs/Notes) and text-fields (Tasks): its own Yjs roots, its own
 * file text. Sheets registers `ycsv` (sheets-core/src/collab/register.ts).
 *
 * Everything the session does with the body goes through these four calls:
 * emptiness, the deterministic seed, and reading the file text back. An app
 * registers its shape once at startup and names it in `urls.documentShape`.
 */
export type CollabDocumentShape = {
  id: string;
  /** True when `doc` holds this shape's roots (a fresh doc from IndexedDB or a snapshot). */
  recognises(doc: Y.Doc): boolean;
  /** No body yet. Must not create a shared type. */
  isEmpty(doc: Y.Doc): boolean;
  /** The file text a save sends. Reads only. */
  read(doc: Y.Doc): string;
  /**
   * Write `text` into `target` as the deterministic seed: every client that
   * seeds the same text with the same `salt` produces byte-identical items.
   */
  seed(target: Y.Doc, text: string, options: { origin: string; salt?: string }): void;
  /**
   * Turn `doc` into `text` with minimal edits, keeping every item that did not change
   * (version restore and outside writes, Epic #2399). Runs inside the caller's
   * transaction. `idSalt` makes the ids it mints the same on every client that restores
   * the same text over the same state. A shape without it cannot be restored in place.
   */
  restore?(doc: Y.Doc, text: string, options: { idSalt?: string }): void;
  /**
   * Save the Yjs sidecar gzipped (Sheets decision 11: a grid's state is ~10× smaller
   * gzipped). Loads detect gzip by its magic bytes, so readers never need the flag.
   */
  compressSidecar?: boolean;
};

const shapes = new Map<string, CollabDocumentShape>();
const marked = new WeakMap<Y.Doc, CollabDocumentShape>();

export function registerCollabDocumentShape(shape: CollabDocumentShape): void {
  shapes.set(shape.id, shape);
}

export function collabDocumentShapeById(id: string | undefined): CollabDocumentShape | null {
  return id ? (shapes.get(id) ?? null) : null;
}

/** The session marks its document before IndexedDB loads, so an empty one is known. */
export function markCollabShapeDoc(doc: Y.Doc, shape: CollabDocumentShape): void {
  marked.set(doc, shape);
}

/** The shape of `doc`: the one its session marked, or a registered shape that recognises it. */
export function collabShapeOf(doc: Y.Doc): CollabDocumentShape | null {
  const mark = marked.get(doc);
  if (mark) return mark;
  for (const shape of shapes.values()) {
    if (shape.recognises(doc)) return shape;
  }
  return null;
}

/** The editor's Yjs root (Docs, Notes). */
const EDITOR_ROOT = "default";

/**
 * `shape` when it holds `doc`, else null. A room written before its file had a shape keeps
 * the editor's root and none of the shape's: a `.csv` that Docs edited before Sheets took
 * `.csv` over. Such a room is read the way the editor wrote it, so an offline edit made
 * before the update is saved (and read offline) as written, never as an empty spreadsheet.
 */
export function shapeHolding(
  shape: CollabDocumentShape | null,
  doc: Y.Doc,
): CollabDocumentShape | null {
  if (!shape) return null;
  if (!shape.recognises(doc) && doc.share.has(EDITOR_ROOT)) return null;
  return shape;
}

/**
 * A shape by file extension, loaded on first use. The offline layer (pin hydrate, offline
 * reads, the background save of offline edits) runs where the app that owns the file may not
 * be loaded yet; it asks here by path, so a `.ycsv` is never read or seeded as editor text.
 * An entry point provides the loaders (`src/provide-collab-content-codec.ts`).
 */
export type CollabDocumentShapeProvider = {
  id: string;
  extensions: readonly string[];
  load: () => Promise<CollabDocumentShape>;
};

const providers = new Map<string, CollabDocumentShapeProvider>();

export function provideCollabDocumentShape(provider: CollabDocumentShapeProvider): void {
  for (const extension of provider.extensions) providers.set(extension.toLowerCase(), provider);
}

function providerForPath(path: string | null | undefined): CollabDocumentShapeProvider | null {
  const name = (path ?? "").trim().replace(/\/+$/, "").split("/").pop() ?? "";
  if (!name.includes(".")) return null;
  return providers.get((name.split(".").pop() ?? "").toLowerCase()) ?? null;
}

/** The shape id a file's extension names (`ycsv` for `.ycsv` and `.csv`), without loading it. */
export function collabShapeIdForPath(path: string | null | undefined): string | undefined {
  return providerForPath(path)?.id;
}

/** The shape for a file, registered on first load; null for an editor (Docs/Notes) file. */
export async function loadCollabShapeForPath(
  path: string | null | undefined,
): Promise<CollabDocumentShape | null> {
  const provider = providerForPath(path);
  if (!provider) return null;
  const known = shapes.get(provider.id);
  if (known) return known;
  const shape = await provider.load();
  registerCollabDocumentShape(shape);
  return shape;
}
