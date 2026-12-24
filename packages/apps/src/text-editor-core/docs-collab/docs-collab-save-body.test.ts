import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { markCollabShapeDoc, type CollabDocumentShape } from "@/lib/collab/collab-document-shape";
import { collabSaveBody } from "./docs-collab-save-body";
import { TEXT_FIELDS_TITLE, seedTextFields } from "./docs-collab-text-fields";

vi.mock("./docs-collab-editor-surface", () => ({
  readContentFromYDoc: (doc: Y.Doc) => `editor:${doc.getXmlFragment("default").length}`,
}));

describe("collabSaveBody, text-fields", () => {
  it("counts a title typed while the save was on its way as unsent", () => {
    const doc = new Y.Doc();
    seedTextFields(doc, { title: "Groceries", description: "Buy milk" }, null);
    const body = collabSaveBody(doc, {
      getMarkdownRef: { current: null },
      markdownOverrideRef: { current: null },
    });
    if (!body) throw new Error("expected a body");

    expect(body.editedSince("Buy milk", null)).toBe(false);
    doc.getText(TEXT_FIELDS_TITLE).insert(9, "!");
    expect(body.editedSince("Buy milk", null)).toBe(true);
  });
});

describe("collabSaveBody, a legacy room opened with a shape", () => {
  it("saves the editor text, not the shape's empty read", () => {
    const shape: CollabDocumentShape = {
      id: "stub",
      recognises: (doc) => doc.share.has("sheets"),
      isEmpty: () => true,
      read: () => "FROM-SHAPE",
      seed: () => undefined,
    };
    const doc = new Y.Doc();
    markCollabShapeDoc(doc, shape);
    doc.getXmlFragment("default").insert(0, [new Y.XmlElement("paragraph")]);
    const body = collabSaveBody(doc, {
      getMarkdownRef: { current: null },
      markdownOverrideRef: { current: null },
    });
    expect(body?.markdown).toBe("editor:1");
  });
});
