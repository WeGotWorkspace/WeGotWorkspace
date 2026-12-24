/** @vitest-environment jsdom */
import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { applyContentSeedToYDoc } from "@/text-editor-core/docs-collab/docs-collab-editor-surface";
import { loadCollabShapeForPath } from "@/lib/collab/collab-document-shape";
import { docsCollabIndexedDbKey, docsCollabRoomKey } from "@/lib/collab/docs-collab-persistence";
import { collabDocumentFormat } from "@/lib/collab/docs-collab-utils";
import { readCollabOfflineContent } from "./docs-collab-offline-content";

async function store(path: string, fill: (doc: Y.Doc) => void): Promise<void> {
  const doc = new Y.Doc();
  fill(doc);
  const persistence = new IndexeddbPersistence(
    docsCollabIndexedDbKey(docsCollabRoomKey(path)),
    doc,
  );
  await persistence.whenSynced;
  await persistence.destroy();
  doc.destroy();
}

describe("readCollabOfflineContent", () => {
  it("reads a spreadsheet room as its file text", async () => {
    const path = "/users/ann/Now.csv";
    const shape = await loadCollabShapeForPath(path);
    await store(path, (doc) => shape!.seed(doc, "naam,bedrag\nAnn,5\n", { origin: "seed" }));
    expect(await readCollabOfflineContent(path)).toBe("naam,bedrag\nAnn,5\n");
  });

  it("reads a .csv Docs kept offline before Sheets took .csv over as that text", async () => {
    const path = "/users/ann/Before.csv";
    await store(path, (doc) =>
      applyContentSeedToYDoc(doc, "naam,bedrag\nAnn,7\n", collabDocumentFormat(path)),
    );
    expect(await readCollabOfflineContent(path)).toContain("Ann,7");
  });
});
