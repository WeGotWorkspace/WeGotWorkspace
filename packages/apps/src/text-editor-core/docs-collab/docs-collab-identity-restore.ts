import * as Y from "yjs";
import {
  collabShapeOf,
  shapeHolding,
  type CollabDocumentShape,
} from "@/lib/collab/collab-document-shape";
import { readNoteTitle, writeNoteTitle } from "@/lib/collab/docs-collab-document-title";
import { hash32 } from "@/lib/collab/docs-collab-utils";
import { isTextFieldsDoc } from "@/lib/collab/docs-collab-text-fields-shape";
import { appendRestoreEntry } from "@/lib/versions/restore-log";
import { restoreXmlFragment } from "@/lib/versions/restore-xml";
import type { CollabRestoreEntry } from "@/lib/versions/types";
import type { TextEditorContentFormat } from "@/text-editor-core/src/text-editor-content";
import { applyContentSeedToYDoc } from "./docs-collab-editor-surface";

/** The editor's Yjs root (Docs, Notes, plain text). */
const EDITOR_ROOT = "default";

export type IdentityRestoreOptions = {
  format: TextEditorContentFormat;
  /** Transaction origin: `version-restore`, or the outside-write origin. */
  origin: string;
  /** A note's title to set with the body; null leaves the title alone. */
  title?: string | null;
  /** Appended to `collab-restores` in the same transaction (a version restore only). */
  entry?: CollabRestoreEntry;
  /** The document's shape, when `ydoc` is a scratch copy that has none marked. */
  shape?: CollabDocumentShape | null;
  /** Makes new ids a shape mints (Sheets rows) the same on every client. */
  idSalt?: string;
};

export class RestoreUnsupportedError extends Error {
  constructor(what: string) {
    super(`A version of this kind of document cannot be restored in the editor (${what}).`);
    this.name = "RestoreUnsupportedError";
  }
}

/**
 * Turn the live document into `text` with one minimal-edit transaction (spec § Restore in
 * an open editor). The text is parsed with the document's own codec into a scratch doc; the
 * live doc keeps every block, word, row and cell that did not change, so offline peers'
 * edits to them merge when they come back. Docs and text: `restoreXmlFragment`. A shape
 * (Sheets) restores its own roots.
 */
export function restoreDocumentToText(
  ydoc: Y.Doc,
  text: string,
  { format, origin, title = null, entry, shape, idSalt }: IdentityRestoreOptions,
): void {
  if (isTextFieldsDoc(ydoc)) throw new RestoreUnsupportedError("text fields");
  const owner = shape === undefined ? shapeHolding(collabShapeOf(ydoc), ydoc) : shape;
  if (owner && !owner.restore) throw new RestoreUnsupportedError(owner.id);
  // Parse outside the transaction: the codec runs a headless editor on its own doc.
  const target = owner ? null : new Y.Doc();
  if (target) applyContentSeedToYDoc(target, text, format);
  try {
    ydoc.transact(() => {
      if (owner?.restore) owner.restore(ydoc, text, { idSalt });
      else if (target)
        restoreXmlFragment(ydoc.getXmlFragment(EDITOR_ROOT), target.getXmlFragment(EDITOR_ROOT));
      if (title !== null && readNoteTitle(ydoc) !== title) writeNoteTitle(ydoc, title);
      if (entry) appendRestoreEntry(ydoc, entry);
    }, origin);
  } finally {
    target?.destroy();
  }
}

/**
 * Whether restoring `text` would change the document at all: the same restore,
 * run on a scratch copy. A version equal to the current text restores nothing,
 * so it is not logged, marked or saved.
 */
export function restoreWouldChange(
  ydoc: Y.Doc,
  text: string,
  format: TextEditorContentFormat,
): boolean {
  const shape = shapeHolding(collabShapeOf(ydoc), ydoc);
  const scratch = new Y.Doc({ gc: ydoc.gc });
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(ydoc));
    let changed = false;
    scratch.on("update", () => {
      changed = true;
    });
    restoreDocumentToText(scratch, text, { format, origin: "version-restore-dry-run", shape });
    return changed;
  } finally {
    scratch.destroy();
  }
}

/**
 * The outside-write restore as one update every client computes byte for byte (#1349).
 *
 * Each client that reads the outside text over the same stored state applies the restore to
 * a scratch copy of that state, under a client id taken from the state and the text, and
 * merges the result. Two clients therefore write the same items (merged once, never twice),
 * and the live document's own unsaved edits merge with it like any peer's.
 */
export function externalTextRestoreUpdate(
  ydoc: Y.Doc,
  serverState: Uint8Array,
  text: string,
  title: string | null,
  format: TextEditorContentFormat,
  shape: CollabDocumentShape | null,
): Uint8Array {
  const serverVector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(serverState));
  const base = `identity-restore\u0000${format}\u0000${title ?? ""}\u0000${text}\u0000${[
    ...serverVector,
  ]
    .sort((a, b) => a[0] - b[0])
    .join(",")}`;
  const local = Y.decodeStateVector(Y.encodeStateVector(ydoc));
  const scratch = new Y.Doc({ gc: ydoc.gc });
  try {
    Y.applyUpdate(scratch, serverState);
    scratch.clientID = freeClientId(base, local, serverVector);
    const before = Y.encodeStateVector(scratch);
    restoreDocumentToText(scratch, text, {
      format,
      origin: "external-restore-scratch",
      title,
      shape,
      idSalt: String(scratch.clientID),
    });
    return Y.encodeStateAsUpdate(scratch, before);
  } finally {
    scratch.destroy();
  }
}

/**
 * A client id from `base` that the stored state does not hold, and that this document does
 * not hold beyond it: its own earlier restore of the same text (deleted since, or not yet
 * saved) would otherwise share clocks with the new one, and Yjs keeps only the first.
 */
function freeClientId(
  base: string,
  local: ReadonlyMap<number, number>,
  server: ReadonlyMap<number, number>,
): number {
  for (let n = 0; ; n += 1) {
    const id = hash32(n === 0 ? base : `${base}#${n}`);
    if (id === 0 || server.has(id)) continue;
    if ((local.get(id) ?? 0) === 0) return id;
  }
}
