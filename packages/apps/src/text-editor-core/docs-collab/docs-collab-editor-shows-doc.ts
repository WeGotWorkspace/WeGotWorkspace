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

/**
 * Per editor: the Y.Doc it was last found to show exactly. Stays true while every change to the
 * body went through the editor's own Yjs binding (its keys, or a peer's change the binding drew
 * in the same transaction): the editor then still shows the doc, with no copy to compare.
 */
type ShownDoc = { ydoc: Y.Doc; shows: boolean };
const shownDocs = new WeakMap<Editor, ShownDoc>();

/** The editor's Yjs binding draws `body` now: bound to this editor's view, not torn down. */
function bindingDraws(editor: Editor, body: Y.XmlFragment): boolean {
  if (editor.isDestroyed) return false;
  const binding = (
    ySyncPluginKey.getState(editor.state) as
      { binding?: { type?: unknown; prosemirrorView?: unknown } | null } | undefined
  )?.binding;
  return !!binding && binding.type === body && binding.prosemirrorView === editor.view;
}

/** True when a type the transaction changed sits in `body` (or is it). */
function touches(transaction: Y.Transaction, body: Y.XmlFragment): boolean {
  type Node = { _item?: { parent?: unknown } | null };
  for (const type of transaction.changed.keys()) {
    let cur: Node | null = type as Node;
    while (cur) {
      if (cur === (body as unknown)) return true;
      cur = (cur._item?.parent as Node | undefined) ?? null;
    }
  }
  return false;
}

function watchShownDoc(editor: Editor, source: Y.Doc): ShownDoc {
  const known = shownDocs.get(editor);
  if (known && known.ydoc === source) return known;
  const shown: ShownDoc = { ydoc: source, shows: false };
  const body = source.getXmlFragment(BODY_FIELD);
  // After the transaction's observers: the binding has drawn the change by now, if it draws.
  const onTransaction = (transaction: Y.Transaction) => {
    if (!shown.shows || !touches(transaction, body)) return;
    if (!bindingDraws(editor, body)) shown.shows = false;
  };
  source.on("afterTransaction", onTransaction);
  editor.on("destroy", () => source.off("afterTransaction", onTransaction));
  shownDocs.set(editor, shown);
  return shown;
}

/**
 * True when `editor` shows exactly what `source` holds: its document equals the one the
 * Y.Doc converts to with the editor's own schema. Its text is then the Y.Doc's text, with
 * no serialising (#3311). False when the view has not caught up with the doc yet (a
 * reconnect that applied the server state first), and for a destroyed editor.
 *
 * Compared in full once; after that only while a body change reached the doc without the
 * editor's binding drawing it: a copy and conversion of a long document took most of a
 * second on every save (#3266).
 */
export function editorShowsYDoc(editor: Editor, source: Y.Doc): boolean {
  if (editor.isDestroyed) return false;
  const shown = watchShownDoc(editor, source);
  if (shown.shows && bindingDraws(editor, source.getXmlFragment(BODY_FIELD))) return true;
  const copy = copyOf(source);
  try {
    const node = yXmlFragmentToProseMirrorRootNode(copy.getXmlFragment(BODY_FIELD), editor.schema);
    shown.shows = editor.state.doc.eq(node);
    return shown.shows;
  } catch {
    shown.shows = false;
    return false;
  } finally {
    copy.destroy();
  }
}

/**
 * Compare once in idle time, so the first save during typing does not (#3266): an editor
 * built from the Y.Doc shows it, and from then on the binding keeps it so.
 */
export function checkEditorShowsYDocWhenIdle(editor: Editor, source: Y.Doc): () => void {
  const run = () => {
    if (!editor.isDestroyed) editorShowsYDoc(editor, source);
  };
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 10_000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 2_000);
  return () => clearTimeout(id);
}
