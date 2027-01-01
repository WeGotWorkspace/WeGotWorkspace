import { Editor } from "@tiptap/react";
import Collaboration from "@tiptap/extension-collaboration";
import { Slice } from "@tiptap/pm/model";
import {
  yXmlFragmentToProseMirrorFragment,
  yXmlFragmentToProseMirrorRootNode,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import StarterKit from "@tiptap/starter-kit";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  setTextEditorContent,
  type TextEditorContentFormat,
} from "@/text-editor-core/src/text-editor-content";
import { getAcceptedTextEditorContent } from "@/text-editor-core/src/text-editor-track-changes";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { DocsTrackChangesExtension } from "@/text-editor-core/src/text-editor-track-changes-marks";
import { DocsCollabEditor } from "./docs-collab-editor";
import { seedClientId } from "./docs-collab-seed";

const SEED_ORIGIN = "seed";

export type DocsCollabEditorSurfaceProps = {
  ydoc: Y.Doc;
  awareness: Awareness;
  user: { name: string; color: string };
  trackChangesUserKey: string;
  onMarkdownChange: (getMarkdown: () => string) => void;
};

/** @deprecated Use DocsCollabEditor — kept for thin embeds */
export function DocsCollabEditorSurface(props: DocsCollabEditorSurfaceProps) {
  return <DocsCollabEditor {...props} sheetFill formatBar={false} className="min-h-[70vh]" />;
}

/** Seed helper (yjs-demos#16) — used before mounting the collab editor surface */
export function applyContentSeedToYDoc(
  target: Y.Doc,
  content: string,
  format: TextEditorContentFormat = "markdown",
  seedBase?: string,
): void {
  const temp = new Y.Doc();
  // Identical content must yield identical items, or two clients that both
  // bootstrap an unsidecarred document keep each other's copy (#1089).
  temp.clientID = seedClientId(format, content, seedBase);
  const tempEditor = new Editor({
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false, hardBreak: false }),
      Collaboration.configure({ document: temp }),
      ...createTextEditorExtensions({ format }).filter((ext) => ext.name !== "starterKit"),
    ],
    editorProps: {
      attributes: { class: "text-editor-prose focus:outline-none" },
    },
  });
  setTextEditorContent(tempEditor, content, format);
  Y.applyUpdate(target, Y.encodeStateAsUpdate(temp), SEED_ORIGIN);
  tempEditor.destroy();
}

/** The Y.Doc field the editors bind to (`Collaboration`'s default). */
const BODY_FIELD = "default";

/**
 * A copy to read from. y-prosemirror's conversion merges adjacent text and deletes nodes
 * that do not fit the schema as it reads, so it never reads the live doc.
 */
function copyOf(source: Y.Doc): Y.Doc {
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
 * A reader with the live editor's schema, suggestion marks included, and no view: it
 * never mounts, so a long document is not rendered to DOM. Same suggestion marks as the
 * live editor ({@link DocsTrackChangesExtension}), so a save never writes author names or
 * session colours (#1610).
 */
function createContentReader(format: TextEditorContentFormat): Editor {
  return new Editor({
    element: null,
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false, hardBreak: false }),
      ...createTextEditorExtensions({ format }).filter((ext) => ext.name !== "starterKit"),
      DocsTrackChangesExtension,
    ],
  });
}

/**
 * Serialize a collab Y.Doc to markdown or plain text (inverse of applyContentSeedToYDoc).
 * Reads a copy: callers pass the live doc, and a read must never write to it (#1697).
 *
 * The copy's body becomes ProseMirror content the way the editor binding builds it (text
 * that does not fit the schema is left out), and replaces the reader's empty document in
 * one transaction marked as coming from the binding, as the binding's first render does.
 * No editor view is built (#3311): the bytes are the same as a bound editor's.
 */
export function readContentFromYDoc(
  source: Y.Doc,
  format: TextEditorContentFormat = "markdown",
): string {
  const copy = copyOf(source);
  const reader = createContentReader(format);
  try {
    const content = yXmlFragmentToProseMirrorFragment(
      copy.getXmlFragment(BODY_FIELD),
      reader.schema,
    );
    const { state } = reader;
    reader.view.dispatch(
      state.tr
        .replace(0, state.doc.content.size, new Slice(content, 0, 0))
        .setMeta(ySyncPluginKey, { isChangeOrigin: true }),
    );
    // Same as the live editor's save: pending suggestions stay out of the file.
    return getAcceptedTextEditorContent(reader, format);
  } finally {
    reader.destroy();
    copy.destroy();
  }
}
