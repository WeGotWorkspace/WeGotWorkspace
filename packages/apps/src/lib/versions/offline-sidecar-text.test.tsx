import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { loadCollabContentCodec } from "@/lib/collab/collab-content-codec";
import { textOfSidecar } from "./offline-sidecar-text";

describe("textOfSidecar", () => {
  it("reads the stored text of a sidecar alone", async () => {
    const { applyContentSeedToYDoc } = await loadCollabContentCodec();
    const doc = new Y.Doc();
    applyContentSeedToYDoc(doc, "# Plan\n\nFirst **step**.\n", "markdown");
    const update = Y.encodeStateAsUpdate(doc);
    doc.destroy();

    expect(await textOfSidecar("users/ada/plan.md", update)).toBe("# Plan\n\nFirst **step**.");
  });
});
