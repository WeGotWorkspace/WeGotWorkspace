import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { canonicalXml, restoreXmlFragment } from "./restore-xml";

function paragraphs(doc: Y.Doc, texts: string[], name = "default"): Y.XmlFragment {
  const frag = doc.getXmlFragment(name);
  frag.insert(
    0,
    texts.map((text) => {
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(text)]);
      return p;
    }),
  );
  return frag;
}

const read = (frag: Y.XmlFragment) => frag.toArray().map((p) => canonicalXml(p as Y.XmlElement));

describe("restoreXmlFragment", () => {
  it("turns the live tree into the target and keeps unchanged blocks", () => {
    const live = new Y.Doc();
    const cur = paragraphs(live, ["one two", "three four", "five"]);
    const kept = cur.get(0);
    const target = new Y.Doc();
    const tgt = paragraphs(target, ["one two", "three six four", "seven"]);
    const stats = restoreXmlFragment(cur, tgt);
    expect(read(cur)).toEqual(read(tgt));
    expect(cur.get(0)).toBe(kept);
    expect(stats.keptBlocks).toBe(1);
  });

  it("keeps an offline peer's typing in a block the restore only edited", () => {
    const base = new Y.Doc();
    paragraphs(base, ["alpha beta gamma", "delta"]);
    const state = Y.encodeStateAsUpdate(base);
    const restorer = new Y.Doc();
    Y.applyUpdate(restorer, state);
    const offline = new Y.Doc();
    Y.applyUpdate(offline, state);
    // Offline: type a word at the end of the first block.
    const text = (offline.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(text.length, " omega");
    // Restore an old version where "beta" was "BETA" and "delta" did not exist.
    const old = new Y.Doc();
    const tgt = paragraphs(old, ["alpha BETA gamma"]);
    restorer.transact(() => restoreXmlFragment(restorer.getXmlFragment("default"), tgt));
    Y.applyUpdate(restorer, Y.encodeStateAsUpdate(offline));
    const first = restorer.getXmlFragment("default").get(0) as Y.XmlElement;
    expect((first.get(0) as Y.XmlText).toString()).toBe("alpha BETA gamma omega");
    expect(restorer.getXmlFragment("default").length).toBe(1);
  });

  it("changes a mark with a format, not a delete and insert", () => {
    const live = new Y.Doc();
    const cur = paragraphs(live, ["plain bold"]);
    const target = new Y.Doc();
    const tgt = target.getXmlFragment("default");
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    p.insert(0, [t]);
    tgt.insert(0, [p]);
    t.insert(0, "plain ");
    t.insert(6, "bold", { bold: {} });
    const deletes: number[] = [];
    live.on("update", (u: Uint8Array) => {
      deletes.push(Y.decodeUpdate(u).ds.clients.size);
    });
    restoreXmlFragment(cur, tgt);
    expect(read(cur)).toEqual(read(tgt));
    expect(deletes.every((n) => n === 0)).toBe(true);
  });
});
