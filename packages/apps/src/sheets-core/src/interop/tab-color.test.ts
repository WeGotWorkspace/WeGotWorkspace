import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { docToYcsv, textToDoc } from "../model/file";
import { normalizeTabColor, tabColorFromArgb } from "../model/tab-color";
import { docToXlsx } from "./export";
import { importSpreadsheet } from "./import";

describe("tab colour (YCSV §3.2)", () => {
  test("accepts #rgb and #rrggbb, ignores anything else", () => {
    expect(normalizeTabColor("#F00")).toBe("#ff0000");
    expect(normalizeTabColor(" #1155CC ")).toBe("#1155cc");
    expect(normalizeTabColor("red")).toBeUndefined();
    expect(normalizeTabColor("rgb(1,2,3)")).toBeUndefined();
    expect(normalizeTabColor(5)).toBeUndefined();
    expect(tabColorFromArgb("FF1155CC")).toBe("#1155cc");
    expect(tabColorFromArgb("1155CC")).toBeUndefined();
  });

  test("XLSX export writes it and import keeps it, per sheet", async () => {
    const doc = new Y.Doc();
    textToDoc(
      [
        "---",
        "ycsv_version: 1",
        "sheets:",
        "  - ref: a",
        "    header: true",
        "    tab_color: '#cc0000'",
        "  - ref: b",
        "    header: true",
        "---",
        "x",
        "1",
        "---",
        "y",
        "2",
        "",
      ].join("\n"),
      doc,
    );
    const { bytes } = await docToXlsx(doc);
    const copy = new Uint8Array(bytes).buffer;
    const { text } = await importSpreadsheet(copy, "colours.xlsx");
    expect(text).toMatch(/tab_color: ['"]?#cc0000/);
    expect(text.match(/tab_color/g)).toHaveLength(1);
    expect(docToYcsv(doc)).toContain("#cc0000");
  });
});
