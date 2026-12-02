import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  createVersionEditorsCollector,
  updateClients,
  versionEditorsHeader,
} from "./restore-editors";

function edit(clientID: number, text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  let update: Uint8Array = new Uint8Array();
  doc.on("update", (u: Uint8Array) => (update = u));
  doc.getText("t").insert(0, text);
  return update;
}

describe("version editors", () => {
  it("names the writers of an update", () => {
    expect(updateClients(edit(7, "hi"))).toEqual([7]);
    expect(updateClients(new Uint8Array([1, 2, 3]))).toEqual([]);
  });

  it("collects the person and peers known by awareness", () => {
    const c = createVersionEditorsCollector("ada");
    c.noteUpdate(edit(1, "a"), true);
    c.noteUpdate(edit(2, "b"), false);
    expect(c.pending()).toEqual(["ada"]);
    c.learn(2, "bob");
    expect(c.pending()).toEqual(["ada", "bob"]);
  });

  it("forgets saved ids but keeps one that edited during the save", () => {
    const c = createVersionEditorsCollector("ada");
    c.learn(2, "bob");
    c.noteUpdate(edit(1, "a"), true);
    c.noteUpdate(edit(2, "b"), false);
    const sent = c.pending();
    c.noteUpdate(edit(2, "c"), false);
    c.landed(sent);
    expect(c.pending()).toEqual(["bob"]);
  });

  it("writes a header without separators inside ids", () => {
    expect(versionEditorsHeader(["ada", "bob"])).toBe("ada,bob");
    expect(versionEditorsHeader(["a,b", ""])).toBeNull();
  });
});
