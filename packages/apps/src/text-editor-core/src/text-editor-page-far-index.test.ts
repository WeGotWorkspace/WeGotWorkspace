import { Schema } from "@tiptap/pm/model";
import { describe, expect, it } from "vitest";
import { topLevelBlockAt, topLevelIndex } from "@/text-editor-core/src/text-editor-page-far";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    quote: { group: "block", content: "block+" },
    text: {},
  },
});

function doc() {
  const p = (text: string) => schema.node("paragraph", null, text ? schema.text(text) : []);
  return schema.node("doc", null, [
    p("one"),
    p(""),
    schema.node("quote", null, [p("inside"), p("x")]),
    p("last words"),
  ]);
}

describe("top-level block lookups", () => {
  it("agree with doc.resolve at every position", () => {
    const d = doc();
    for (let pos = 0; pos < d.content.size; pos++) {
      const $pos = d.resolve(pos);
      expect(topLevelIndex(d, pos), `index at ${pos}`).toBe($pos.index(0));
      expect(topLevelBlockAt(d, pos), `block at ${pos}`).toBe(
        $pos.depth === 0 ? $pos.index(0) : null,
      );
    }
  });

  it("keep out of range positions in the document", () => {
    const d = doc();
    expect(topLevelBlockAt(d, -1)).toBeNull();
    expect(topLevelBlockAt(d, d.content.size)).toBeNull();
    expect(topLevelIndex(d, d.content.size)).toBe(d.childCount - 1);
  });
});
