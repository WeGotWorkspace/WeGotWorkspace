import { Editor } from "@tiptap/react";
import { Slice } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import {
  updateYFragment,
  yXmlFragmentToProseMirrorFragment,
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
import { copyOf } from "./docs-collab-editor-shows-doc";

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
  // The document is read without an editor view: a bound editor drew every block to DOM only
  // to throw it away (about a second on a 1,000-page Doc). The Y writes are the collaboration
  // binding's own, from an empty fragment, in one transaction: the items stay identical
  // (`docs-collab-seed-items.test.ts` compares them with a bound editor's, byte for byte).
  const reader = new Editor({
    element: null,
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false, hardBreak: false }),
      ...createTextEditorExtensions({ format }).filter((ext) => ext.name !== "starterKit"),
    ],
  });
  try {
    // Unmounted, the editor's state has no plugins; with them its transactions run the
    // plugins' appended transactions (a trailing paragraph) as a mounted editor's do.
    reader.view.updateState(
      EditorState.create({
        doc: reader.state.doc,
        schema: reader.schema,
        plugins: reader.extensionManager.plugins,
      }),
    );
    setTextEditorContent(reader, content, format);
    const { doc } = reader.state;
    // The binding writes nothing while the document is still the empty one.
    if (doc.content.findDiffStart(doc.type.createAndFill()!.content) === null) return;
    temp.transact(() => {
      updateYFragment(temp, temp.getXmlFragment(BODY_FIELD), doc, {
        mapping: new Map(),
        isOMark: new Map(),
      });
    }, ySyncPluginKey);
    Y.applyUpdate(target, Y.encodeStateAsUpdate(temp), SEED_ORIGIN);
  } finally {
    reader.destroy();
  }
}

/** The Y.Doc field the editors bind to (`Collaboration`'s default). */
const BODY_FIELD = "default";

export { editorShowsYDoc } from "./docs-collab-editor-shows-doc";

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
