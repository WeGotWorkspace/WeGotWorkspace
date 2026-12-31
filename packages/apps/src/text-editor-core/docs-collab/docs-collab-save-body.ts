import * as Y from "yjs";
import { collabShapeOf, shapeHolding } from "@/lib/collab/collab-document-shape";
import { docStateOf, noteServerBase, type DocState } from "@/lib/collab/collab-server-base";
import type { Editor } from "@tiptap/core";
import { editorShowsYDoc, readContentFromYDoc } from "./docs-collab-editor-surface";
import { editorBehindGetter } from "./docs-collab-editor-getter";
import {
  isTextFieldsDoc,
  readTextFields,
  readTextFieldsBase,
  textFieldsContentTag,
  textFieldsMetaToken,
  writeTextFieldsBaseIfUnchanged,
} from "./docs-collab-text-fields";

/**
 * What a collab save sends, read from the document through its shape. A
 * text-fields document (#2208) is its own save body, with no editor getter;
 * Docs and Notes read the editor (or the override) as before.
 */
export type CollabSaveBody = {
  /** The body to send now. */
  markdown: string;
  /** The body as the document holds it at this moment. */
  current: () => string;
  /** The body after a 412 merge; without an editor getter, the body sent. */
  afterMerge: () => string;
  /** The tag a save with no stored state names: the text it started from. */
  seenFallback: () => string | null;
  /** A text-fields body: its save signature is taken when the request starts. */
  textFields: boolean;
  /**
   * Typing landed while the save was on its way. For Docs and Notes this compares the
   * Y.Doc's state now with its state when the saved text was read (#3311).
   */
  editedSince: (saved: string, latest: (() => string) | null) => boolean;
  /** Called before the request; records what the save carried once it lands. */
  startSave: () => { landed: (saved: string) => Promise<void> };
};

export function collabSaveBody(
  ydoc: Y.Doc | null,
  refs: {
    getMarkdownRef: { current: (() => string) | null };
    markdownOverrideRef: { current: string | null };
  },
  holdSave?: () => boolean,
): CollabSaveBody | null {
  if (!ydoc || holdSave?.()) return null;
  // A registered shape (Sheets: YCSV) is its own save body, like text-fields.
  // A room from before the file had a shape (a `.csv` Docs edited) saves its editor text.
  const shape = shapeHolding(collabShapeOf(ydoc), ydoc);
  const legacy = !shape && collabShapeOf(ydoc) !== null;
  const getMd = shape
    ? () => shape.read(ydoc)
    : (refs.getMarkdownRef.current ?? (legacy ? () => readContentFromYDoc(ydoc, "text") : null));
  const override = refs.markdownOverrideRef.current;
  const textFields = isTextFieldsDoc(ydoc);
  if (!getMd && override === null && !textFields) return null;
  const current = () =>
    textFields
      ? readTextFields(ydoc).description
      : shape
        ? shape.read(ydoc)
        : markdownForSave(ydoc, getMd ? getMd() : "", editorBehindGetter(getMd));
  const markdown = override ?? current();
  // The title the request carries; typing in it while the save is on its way is not in the body.
  const sentTitle = textFields ? readTextFields(ydoc).title : "";
  // The doc's state when the text the request carries was read: taken when the request
  // starts (nothing runs between the read above and `startSave`), again after a 412 merge.
  let readState: DocState | null = null;
  return {
    textFields,
    markdown,
    current,
    afterMerge: () => {
      const merged = getMd || textFields ? current() : markdown;
      readState = docStateOf(ydoc);
      return merged;
    },
    seenFallback: () => (textFields ? (readTextFieldsBase(ydoc)?.contentTag ?? null) : null),
    editedSince: (saved, latest) => {
      if (textFields) return current() !== saved || readTextFields(ydoc).title !== sentTitle;
      if (shape) return shape.read(ydoc) !== saved;
      // No editor bound yet (a title edit first): nothing typed in the body to keep.
      if (!latest) return false;
      // Any change to the doc since its text was read: typing, a peer's update, a merge.
      if (readState) return !sameDocState(readState, docStateOf(ydoc));
      return markdownForSave(ydoc, latest(), editorBehindGetter(latest)) !== saved;
    },
    startSave: () => {
      // What the server holds once this save lands (#3215): at least the state sent now.
      const sent = docStateOf(ydoc);
      readState = sent;
      const textFieldsBase = textFields ? textFieldsSaveBase(ydoc) : null;
      return {
        landed: async (saved) => {
          const write = await textFieldsBase?.landed(saved);
          noteServerBase(ydoc, { snapshot: sent, write });
        },
      };
    },
  };
}

/**
 * The text a Docs or Notes save sends: the editor's, unless the Y.Doc holds more. A
 * reconnect can apply the server Y.Doc before the editor view catches up; saving the shorter
 * view would replace the other person's edit. While `editor` (the one `editorMarkdown` was
 * read from) shows what the doc holds, the doc is not read again (#3311).
 */
export function markdownForSave(
  ydoc: Y.Doc,
  editorMarkdown: string,
  editor: Editor | null = null,
): string {
  // An empty editor text is sent as it is: there is nothing for the doc to hold more of.
  if (editorMarkdown === "") return editorMarkdown;
  if (editor && editorShowsYDoc(editor, ydoc)) return editorMarkdown;
  try {
    const fromDoc = readContentFromYDoc(ydoc);
    if (fromDoc.includes(editorMarkdown) && fromDoc.length > editorMarkdown.length) {
      return fromDoc;
    }
  } catch {
    // The editor string is still a valid save body.
  }
  return editorMarkdown;
}

/** Two doc states hold the same clocks and the same deletions. */
function sameDocState(a: DocState, b: DocState): boolean {
  if (a.sv.size !== b.sv.size || a.ds.size !== b.ds.size) return false;
  for (const [client, clock] of a.sv) if (b.sv.get(client) !== clock) return false;
  for (const [client, ranges] of a.ds) {
    const other = b.ds.get(client);
    if (!other || other.length !== ranges.length) return false;
    for (let i = 0; i < ranges.length; i += 1) {
      if (other[i].clock !== ranges[i].clock || other[i].len !== ranges[i].len) return false;
    }
  }
  return true;
}

/**
 * What a text-fields save records as `base` once it lands: the text and
 * vector as encoded now, written only if `text-fields-meta` did not change
 * meanwhile (a replacement or a peer's newer `base` wins). Returns the doc
 * snapshots just before and after that write.
 */
function textFieldsSaveBase(ydoc: Y.Doc): {
  landed: (savedDescription: string) => Promise<{ before: DocState; after: DocState }>;
} {
  const token = textFieldsMetaToken(ydoc);
  const { title } = readTextFields(ydoc);
  const vector: Record<string, number> = {};
  for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVector(ydoc))) {
    vector[String(client)] = clock;
  }
  return {
    landed: async (description) => {
      const contentTag = await textFieldsContentTag({ title, description });
      const before = docStateOf(ydoc);
      writeTextFieldsBaseIfUnchanged(ydoc, token, { contentTag, title, description, vector });
      return { before, after: docStateOf(ydoc) };
    },
  };
}

/**
 * The save body a pending-flag signature is taken from: a text-fields
 * document's description, or the editor's markdown. Null when neither exists.
 */
export function pendingSignatureBody(
  ydoc: Y.Doc,
  getMarkdown: (() => string) | null,
): string | null {
  if (isTextFieldsDoc(ydoc)) return readTextFields(ydoc).description;
  const shape = shapeHolding(collabShapeOf(ydoc), ydoc);
  if (shape) return shape.read(ydoc);
  if (!getMarkdown && collabShapeOf(ydoc)) return readContentFromYDoc(ydoc, "text");
  return getMarkdown ? getMarkdown() : null;
}
