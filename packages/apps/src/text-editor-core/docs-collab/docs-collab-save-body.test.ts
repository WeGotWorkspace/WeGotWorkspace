import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { markCollabShapeDoc, type CollabDocumentShape } from "@/lib/collab/collab-document-shape";
import { docStateOf, serverBaseStore, type DocState } from "@/lib/collab/collab-server-base";
import { heldBySave, snapshotTag } from "@/lib/collab/collab-server-base-math";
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

  it("notes the state after the recorded base as held, so peers match its tag (#3215)", async () => {
    const doc = new Y.Doc();
    seedTextFields(doc, { title: "Groceries", description: "Buy milk" }, null);
    const body = collabSaveBody(doc, {
      getMarkdownRef: { current: null },
      markdownOverrideRef: { current: null },
    });
    if (!body) throw new Error("expected a body");
    const held: (DocState | undefined)[] = [];
    serverBaseStore.watchers.set(doc, (input) => void held.push(heldBySave(input)));

    await body.startSave().landed("Buy milk");

    expect(held).toHaveLength(1);
    expect(snapshotTag(held[0]!)).toBe(snapshotTag(docStateOf(doc)));
  });

  it("keeps the sent state as held when a peer edit arrived meanwhile", async () => {
    const doc = new Y.Doc();
    seedTextFields(doc, { title: "Groceries", description: "Buy milk" }, null);
    const body = collabSaveBody(doc, {
      getMarkdownRef: { current: null },
      markdownOverrideRef: { current: null },
    });
    if (!body) throw new Error("expected a body");
    const held: (DocState | undefined)[] = [];
    serverBaseStore.watchers.set(doc, (input) => void held.push(heldBySave(input)));

    const save = body.startSave();
    const sent = docStateOf(doc);
    doc.getText(TEXT_FIELDS_TITLE).insert(9, "!");
    await save.landed("Buy milk");

    expect(snapshotTag(held[0]!)).toBe(snapshotTag(sent));
    expect(snapshotTag(sent)).not.toBe(snapshotTag(docStateOf(doc)));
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
