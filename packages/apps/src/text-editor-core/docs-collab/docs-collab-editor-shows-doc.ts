import type { Editor } from "@tiptap/core";
import { yXmlFragmentToProseMirrorRootNode, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

/** The Y.Doc field the editors bind to (`Collaboration`'s default). */
const BODY_FIELD = "default";

/**
 * A copy to read from. y-prosemirror's conversion merges adjacent text and deletes nodes
 * that do not fit the schema as it reads, so it never reads the live doc.
 */
export function copyOf(source: Y.Doc): Y.Doc {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(source));
  return copy;
}

type SyncState = {
  binding?: {
    type?: unknown;
    prosemirrorView?: unknown;
    invalidContentError?: unknown;
  } | null;
  snapshot?: unknown;
  prevSnapshot?: unknown;
};

/**
 * The editor's Yjs binding draws `body` as it is now: bound to this editor's view, showing the
 * doc (no version snapshot) and holding nothing the schema refused. The binding renders the
 * whole fragment when it binds and draws every later change in the same Yjs transaction, so the
 * editor then shows the doc.
 */
function bindingDraws(editor: Editor, body: Y.XmlFragment): boolean {
  const sync = ySyncPluginKey.getState(editor.state) as SyncState | undefined;
  const binding = sync?.binding;
  return (
    !!binding &&
    binding.type === body &&
    binding.prosemirrorView === editor.view &&
    (binding.invalidContentError ?? null) === null &&
    sync?.snapshot == null &&
    sync?.prevSnapshot == null
  );
}

/**
 * True when `editor` shows exactly what `source` holds: its document equals the one the
 * Y.Doc converts to with the editor's own schema. Its text is then the Y.Doc's text, with
 * no serialising (#3311). False when the view has not caught up with the doc yet (a
 * reconnect that applied the server state first), and for a destroyed editor.
 *
 * While the editor's binding draws the doc's body that holds by construction; only an editor
 * bound elsewhere (or not at all) is compared in full: a copy and conversion of a long
 * document took most of a second on every save (#3266).
 */
export function editorShowsYDoc(editor: Editor, source: Y.Doc): boolean {
  if (editor.isDestroyed) return false;
  if (bindingDraws(editor, source.getXmlFragment(BODY_FIELD))) return true;
  const copy = copyOf(source);
  try {
    const node = yXmlFragmentToProseMirrorRootNode(copy.getXmlFragment(BODY_FIELD), editor.schema);
    return editor.state.doc.eq(node);
  } catch {
    return false;
  } finally {
    copy.destroy();
  }
}
