/** @vitest-environment jsdom */
import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { DOCS_DEMO_MARKDOWN } from "@/lib/api/mock/docs-demo-content";
import { EXPORT_FIXTURE_MARKDOWN } from "@/text-editor-core/src/export/text-editor-export-fixture";
import {
  MARKDOWN_CORPUS,
  PASTE_CORPUS,
} from "@/text-editor-core/src/markdown-golden/text-editor-markdown-corpus";
import {
  generateDocument,
  seededRandom,
} from "@/text-editor-core/src/markdown-golden/text-editor-markdown-generator";
import {
  getTextEditorContent,
  setTextEditorContent,
  type TextEditorContentFormat,
} from "@/text-editor-core/src/text-editor-content";
import { createTextEditorExtensions } from "@/text-editor-core/src/text-editor-extensions";
import { TEXT_EDITOR_DEMO_MARKDOWN } from "@/text-editor-core/src/text-editor-fixtures";
import { applyContentSeedToYDoc } from "./docs-collab-editor-surface";
import { seedClientId } from "./docs-collab-seed";

/**
 * The seed before it read the document without a view: an editor bound to the seed doc, whose
 * collaboration binding wrote the items. Clients still running it must get the same items from
 * the same content (#1089), so the two must agree byte for byte.
 */
function boundEditorSeed(content: string, format: TextEditorContentFormat): Uint8Array {
  const temp = new Y.Doc();
  temp.clientID = seedClientId(format, content);
  const editor = new Editor({
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false, underline: false, hardBreak: false }),
      Collaboration.configure({ document: temp }),
      ...createTextEditorExtensions({ format }).filter((ext) => ext.name !== "starterKit"),
    ],
  });
  try {
    setTextEditorContent(editor, content, format);
    return Y.encodeStateAsUpdate(temp);
  } finally {
    editor.destroy();
  }
}

function headlessSeed(content: string, format: TextEditorContentFormat): Uint8Array {
  const target = new Y.Doc();
  applyContentSeedToYDoc(target, content, format);
  return Y.encodeStateAsUpdate(target);
}

function markdownOf(json: JSONContent): string {
  const editor = new Editor({ extensions: createTextEditorExtensions({ format: "markdown" }) });
  try {
    editor.commands.setContent(json);
    return getTextEditorContent(editor, "markdown");
  } finally {
    editor.destroy();
  }
}

function corpus(): { name: string; markdown: string }[] {
  const random = seededRandom(1089);
  return [
    ...MARKDOWN_CORPUS,
    ...PASTE_CORPUS.map(({ name, markdown }) => ({ name: `paste ${name}`, markdown })),
    { name: "docs demo", markdown: DOCS_DEMO_MARKDOWN },
    { name: "export fixture", markdown: EXPORT_FIXTURE_MARKDOWN },
    { name: "editor demo", markdown: TEXT_EDITOR_DEMO_MARKDOWN },
    { name: "empty", markdown: "" },
    ...Array.from({ length: 40 }, (_, i) => ({
      name: `generated ${i}`,
      markdown: markdownOf(generateDocument(random)),
    })),
  ];
}

describe("applyContentSeedToYDoc", () => {
  it("makes the same items as an editor bound to the seed doc, for every fixture", () => {
    for (const { name, markdown } of corpus()) {
      expect(headlessSeed(markdown, "markdown"), name).toEqual(
        boundEditorSeed(markdown, "markdown"),
      );
    }
  }, 60_000);

  it("and for plain text", () => {
    for (const { name, markdown } of corpus().slice(0, 20)) {
      expect(headlessSeed(markdown, "text"), name).toEqual(boundEditorSeed(markdown, "text"));
    }
  }, 60_000);
});
