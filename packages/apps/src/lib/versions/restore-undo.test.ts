import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { armRestoreUndo } from "./restore-undo";
import { VERSION_RESTORE_ORIGIN } from "./types";

const TYPING = "typing";

function setup() {
  const doc = new Y.Doc();
  const text = doc.getText("t");
  const manager = new Y.UndoManager(text, {
    trackedOrigins: new Set([TYPING, VERSION_RESTORE_ORIGIN]),
    captureTimeout: 0,
  });
  const edit = (origin: string, fn: () => void) => doc.transact(fn, origin);
  edit(TYPING, () => text.insert(0, "now"));
  return { text, manager, edit };
}

describe("armRestoreUndo", () => {
  it("undoes the restore while it is the latest step", () => {
    const { text, manager, edit } = setup();
    const step = armRestoreUndo(manager);
    edit(VERSION_RESTORE_ORIGIN, () => {
      text.delete(0, text.length);
      text.insert(0, "old");
    });
    expect(step.undo()).toBe(true);
    expect(text.toString()).toBe("now");
  });

  it("refuses once the person edited after the restore, and keeps their edit", () => {
    const { text, manager, edit } = setup();
    const step = armRestoreUndo(manager);
    edit(VERSION_RESTORE_ORIGIN, () => {
      text.delete(0, text.length);
      text.insert(0, "old");
    });
    edit(TYPING, () => text.insert(3, "!"));
    expect(step.undo()).toBe(false);
    expect(text.toString()).toBe("old!");
  });

  it("keeps the editor's own follow-up in the restore's step, and a later edit apart", () => {
    const doc = new Y.Doc();
    const text = doc.getText("t");
    const manager = new Y.UndoManager(text, {
      trackedOrigins: new Set([TYPING, VERSION_RESTORE_ORIGIN]),
      captureTimeout: 60_000,
    });
    doc.transact(() => text.insert(0, "now"), TYPING);
    manager.stopCapturing();
    const step = armRestoreUndo(manager);
    doc.transact(() => text.insert(0, "old "), VERSION_RESTORE_ORIGIN);
    // A follow-up the editor writes right after the restore merges into its step.
    doc.transact(() => text.insert(text.length, "."), TYPING);
    step.seal();
    expect(step.undo()).toBe(true);
    expect(text.toString()).toBe("now");
  });

  it("refuses an edit made after the seal", () => {
    const doc = new Y.Doc();
    const text = doc.getText("t");
    const manager = new Y.UndoManager(text, {
      trackedOrigins: new Set([TYPING, VERSION_RESTORE_ORIGIN]),
      captureTimeout: 60_000,
    });
    const step = armRestoreUndo(manager);
    doc.transact(() => text.insert(0, "old"), VERSION_RESTORE_ORIGIN);
    step.seal();
    doc.transact(() => text.insert(3, "!"), TYPING);
    expect(step.undo()).toBe(false);
    expect(text.toString()).toBe("old!");
  });

  it("does nothing without an undo manager", () => {
    expect(armRestoreUndo(null).undo()).toBe(false);
  });
});
