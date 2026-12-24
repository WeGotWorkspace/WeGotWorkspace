import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { readRestoreEntries } from "@/lib/versions/restore-log";
import { VERSION_HEADERS, VERSION_RESTORE_ORIGIN } from "@/lib/versions/types";
import { applyContentSeedToYDoc, readContentFromYDoc } from "./docs-collab-editor-surface";
import { replaceDocumentWithExternalText } from "./docs-collab-external-write";
import { restoreDocumentToText } from "./docs-collab-identity-restore";
import { restoreVersionInEditor } from "./docs-collab-version-restore";
import {
  pendingRestoredFrom,
  versionEditorsOf,
  versionSaveHeaders,
} from "./docs-collab-version-save";

function seeded(text: string): Y.Doc {
  const doc = new Y.Doc();
  applyContentSeedToYDoc(doc, text, "markdown");
  return doc;
}

function typeAtEnd(doc: Y.Doc, block: number, word: string): void {
  const p = doc.getXmlFragment("default").get(block) as Y.XmlElement;
  const t = p.get(0) as Y.XmlText;
  t.insert(t.length, ` ${word}`);
}

describe("version restore in an open editor", () => {
  it("is one transaction with its origin, logs the restore and is one undo step", () => {
    const doc = seeded("# Title\n\nfirst words\n\nsecond words");
    const undo = new Y.UndoManager(doc.getXmlFragment("default"), {
      trackedOrigins: new Set([VERSION_RESTORE_ORIGIN]),
    });
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tr: Y.Transaction) => origins.push(tr.origin));
    restoreDocumentToText(doc, "# Title\n\nold words", {
      format: "markdown",
      origin: VERSION_RESTORE_ORIGIN,
      entry: { versionId: "v1", by: "ada", at: "2026-12-01T10:00:00Z" },
    });
    expect(origins).toEqual([VERSION_RESTORE_ORIGIN]);
    expect(readContentFromYDoc(doc).trim()).toBe("# Title\n\nold words");
    expect(readRestoreEntries(doc)).toEqual([
      { versionId: "v1", by: "ada", at: "2026-12-01T10:00:00Z" },
    ]);
    undo.undo();
    expect(readContentFromYDoc(doc).trim()).toBe("# Title\n\nfirst words\n\nsecond words");
  });

  it("saves at once with X-Wgw-Restored-From and logs once after an epoch re-read", async () => {
    const doc = seeded("now text");
    const sent: Record<string, string>[] = [];
    const saveNow = vi.fn(async () => {
      const version = versionSaveHeaders(doc);
      sent.push(version.headers);
      if (sent.length === 1) throw Object.assign(new Error("epoch_changed"), { status: 409 });
      version.landed();
    });
    const result = await restoreVersionInEditor({
      ydoc: doc,
      versionId: "v9",
      text: "old text",
      by: "ada",
      format: "markdown",
      saveNow,
      reread: async () => undefined,
      saveInFlight: () => false,
    });
    expect(result).toBe("saved");
    expect(sent.map((h) => h[VERSION_HEADERS.restoredFrom])).toEqual(["v9", "v9"]);
    expect(readRestoreEntries(doc)).toHaveLength(1);
    expect(pendingRestoredFrom(doc)).toBeNull();
    expect(readContentFromYDoc(doc).trim()).toBe("old text");
  });

  it("does nothing for a version equal to the current text", async () => {
    const doc = seeded("same text");
    const saveNow = vi.fn(async () => undefined);
    let updates = 0;
    doc.on("update", () => (updates += 1));
    const result = await restoreVersionInEditor({
      ydoc: doc,
      versionId: "v3",
      text: "same text",
      by: "ada",
      format: "markdown",
      saveNow,
      reread: async () => undefined,
      saveInFlight: () => false,
    });
    expect(result).toBe("unchanged");
    expect(updates).toBe(0);
    expect(saveNow).not.toHaveBeenCalled();
    expect(readRestoreEntries(doc)).toEqual([]);
    expect(pendingRestoredFrom(doc)).toBeNull();
  });

  it("sends who edited in X-Wgw-Editors", () => {
    const doc = seeded("x");
    const editors = versionEditorsOf(doc, "ada");
    let update: Uint8Array = new Uint8Array();
    doc.once("update", (u: Uint8Array) => (update = u));
    typeAtEnd(doc, 0, "y");
    editors.noteUpdate(update, true);
    expect(versionSaveHeaders(doc).headers[VERSION_HEADERS.editors]).toBe("ada");
  });
});

describe("outside writes keep offline edits (#1349)", () => {
  it("keeps a peer's offline typing in a block the outside text kept", () => {
    const server = seeded("alpha beta\n\ngamma delta\n\nepsilon");
    const state = Y.encodeStateAsUpdate(server);
    const offline = new Y.Doc();
    Y.applyUpdate(offline, state);
    typeAtEnd(offline, 1, "offlineword");
    // Two online clients read the same outside text over the same stored state.
    const first = new Y.Doc();
    const second = new Y.Doc();
    replaceDocumentWithExternalText(
      first,
      "alpha beta\n\ngamma delta\n\nnew end",
      null,
      "markdown",
      state,
    );
    replaceDocumentWithExternalText(
      second,
      "alpha beta\n\ngamma delta\n\nnew end",
      null,
      "markdown",
      state,
    );
    Y.applyUpdate(first, Y.encodeStateAsUpdate(second));
    Y.applyUpdate(first, Y.encodeStateAsUpdate(offline));
    expect(readContentFromYDoc(first).trim()).toBe(
      "alpha beta\n\ngamma delta offlineword\n\nnew end",
    );
  });
});
