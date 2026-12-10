// @vitest-environment node
/**
 * THE LOSSLESS GATE (Epic #2388), garbage in: whatever the file holds, every piece of it ends up
 * as a saved card, a counted empty card, or a visible error item that keeps its source text.
 * Nothing disappears silently.
 */
import { describe, expect, it } from "vitest";
import { decodeVcardBytes } from "./decode";
import { splitVcardSegments, UNPARSED_LINE_PROPERTY } from "./vcard-text";
import { runVcardParse, type WorkerItem, type WorkerOut } from "./vcard-parse-run";
import { fixtureVcf } from "./fixtures";

async function read(text: string): Promise<{ items: WorkerItem[]; total: number; empty: number }> {
  const items: WorkerItem[] = [];
  let total = 0;
  let empty = 0;
  await runVcardParse({ text }, 7, async (m: WorkerOut) => {
    if (m.type === "total") ({ total, empty } = m);
    if (m.type === "chunk") items.push(...m.items);
  });
  return { items, total, empty };
}

const card = (uid: string, ...lines: string[]) =>
  ["BEGIN:VCARD", "VERSION:3.0", `UID:${uid}`, `FN:Name ${uid}`, ...lines, "END:VCARD"].join(
    "\r\n",
  );

const nonBlank = (s: string) => s.split(/\r\n|\r|\n/).filter((l) => l.trim() !== "");

describe("every piece of a file is accounted for", () => {
  it("a broken line is kept in vCardProps, the card stays", async () => {
    const { items } = await read(card("c1", "THIS LINE HAS NO COLON", "TEL:+31 6 1"));
    expect(items).toHaveLength(1);
    const kept = (items[0]!.card!.vCardProps as unknown[][]).find(
      (t) => t[0] === UNPARSED_LINE_PROPERTY,
    );
    expect(kept).toBeDefined();
    expect(JSON.stringify(kept)).toContain("THIS LINE HAS NO COLON");
    expect(items[0]!.unconverted).toBeGreaterThanOrEqual(1);
    expect(items[0]!.card!.phones).toBeDefined();
  });

  it("a truncated card at the end of the file becomes a visible error item with its text", async () => {
    const { items, total } = await read(
      `${card("ok")}\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nUID:cut\r\nFN:Cut Off\r\nTEL:+1`,
    );
    expect(total).toBe(2);
    expect(items.map((i) => i.error)).toEqual([undefined, "truncated"]);
    expect(items[1]!.sourceText).toContain("TEL:+1");
    expect(items[1]!.uid).toBe("cut");
    expect(items[1]!.name).toBe("Cut Off");
  });

  it("a card cut off before the next BEGIN does not swallow the next card", async () => {
    const { items } = await read(
      `BEGIN:VCARD\r\nUID:cut\r\nFN:A\r\n${card("next")}\r\n${card("after")}`,
    );
    expect(items.map((i) => i.error ?? i.uid)).toEqual(["truncated", "next", "after"]);
  });

  it("text outside any card is kept as a stray item", async () => {
    const { items } = await read(
      `garbage before\r\n${card("a")}\r\nsome words between\r\nmore\r\n${card("b")}\r\ntrailing`,
    );
    expect(items.map((i) => i.error ?? i.uid)).toEqual([
      "stray_text",
      "a",
      "stray_text",
      "b",
      "stray_text",
    ]);
    expect(items[2]!.sourceText).toBe("some words between\nmore");
  });

  it("an empty card (only VERSION) is counted, not lost", async () => {
    const { items, total, empty } = await read(
      `BEGIN:VCARD\r\nVERSION:3.0\r\nEND:VCARD\r\n${card("a")}`,
    );
    expect(total).toBe(2);
    expect(empty).toBe(1);
    expect(items).toHaveLength(1);
  });

  it("a card over the size limit is an error item holding its whole text", async () => {
    const photo = "A".repeat(2_200_000);
    const text = card("big", `PHOTO;ENCODING=b;TYPE=JPEG:${photo}`);
    const { items } = await read(`${text}\r\n${card("small")}`);
    expect(items[0]!.error).toBe("payload_too_large");
    expect(items[0]!.card).toBeNull();
    expect(items[0]!.sourceText!.includes(photo)).toBe(true);
    expect(items[1]!.card).not.toBeNull();
  });

  it("a multi-byte card over the byte limit (not the character limit) is refused too", async () => {
    const note = "é".repeat(1_100_000); // 1.1M characters, 2.2M bytes
    const { items } = await read(card("bytes", `NOTE:${note}`));
    expect(items[0]!.error).toBe("payload_too_large");
  });

  it("600 extra properties become an error item, never a missing card", async () => {
    const extra = Array.from({ length: 600 }, (_v, i) => `X-FILL-${i}:v`);
    const { items } = await read(`${card("many", ...extra)}\r\n${card("fine")}`);
    expect(items[0]!.error).toBe("payload_too_complex");
    expect(items[0]!.sourceText!.split("\n").filter((l) => l.startsWith("X-FILL-"))).toHaveLength(
      600,
    );
    expect(items[1]!.uid).toBe("fine");
  });

  it("an unknown charset parameter on quoted-printable keeps the card (decoded as UTF-8)", async () => {
    const { items } = await read(
      card("cs", "NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=klingon:caf=C3=A9"),
    );
    expect(JSON.stringify(items[0]!.card)).toContain("café");
  });

  it("a Latin-1 file is read as windows-1252 instead of being damaged", () => {
    const bytes = Uint8Array.from([
      ...new TextEncoder().encode("BEGIN:VCARD\nFN:Andr"),
      0xe9,
      ...new TextEncoder().encode("\nEND:VCARD\n"),
    ]);
    const decoded = decodeVcardBytes(bytes);
    expect(decoded.charset).toBe("windows-1252");
    expect(decoded.text).toContain("André");
    expect(decoded.text).not.toContain("�");
  });

  it("UTF-8 and UTF-16 files are read as they are", () => {
    expect(decodeVcardBytes(new TextEncoder().encode("FN:Zoë")).charset).toBe("utf-8");
    const utf16 = new Uint8Array([
      0xff,
      0xfe,
      ...[..."FN:Zoë"].flatMap((c) => [c.charCodeAt(0), 0]),
    ]);
    const decoded = decodeVcardBytes(utf16);
    expect(decoded).toEqual({ text: "FN:Zoë", charset: "utf-16le" });
  });

  it("random damage to the real fixtures never loses a line and never throws", async () => {
    const base = fixtureVcf("apple-cases") + fixtureVcf("edge-cases");
    let seed = 2388;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let round = 0; round < 60; round++) {
      let text = base;
      for (let k = 0; k < 8; k++) {
        const at = Math.floor(rnd() * text.length);
        const kind = Math.floor(rnd() * 4);
        if (kind === 0) text = text.slice(0, at) + text.slice(at + 1 + Math.floor(rnd() * 40));
        else if (kind === 1) text = text.slice(0, at);
        else if (kind === 2) text = text.slice(0, at) + "\n" + text.slice(at);
        else text = text.slice(0, at) + String.fromCharCode(0, 0x7f, 0xfffd) + text.slice(at);
      }
      const segments = splitVcardSegments(text);
      // Splitter property: the non-blank lines of all segments, in order, are the non-blank lines of the input.
      expect(segments.flatMap((s) => nonBlank(s.text)).join("\n"), `round ${round}`).toBe(
        nonBlank(text).join("\n"),
      );
      const { items, total, empty } = await read(text);
      expect(items.length + empty, `round ${round}`).toBe(total);
      for (const item of items) {
        if (item.card === null) expect(item.sourceText, `round ${round}`).toBeTruthy();
        else expect(item.sourceText).toBeUndefined();
      }
    }
  });
});
