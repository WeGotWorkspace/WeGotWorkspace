import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docToText, textToDoc } from "./file";
import { applySourceText } from "./source-apply";
import { SheetView } from "./view";
import { partsOf, sheetIds, sheetsOf } from "./workbook";

/** Open and save, as Sheets does with a file. */
function reopen(text: string, plainCsv = false): string {
  const doc = new Y.Doc();
  textToDoc(text, doc, {}, { plainCsv });
  return docToText(doc);
}

describe("opening and saving keeps what the file holds", () => {
  it("a .csv whose first line is --- stays plain CSV", () => {
    // The cell `---` is quoted (a reader splitting YCSV would stop there); a short row is padded.
    const saved = reopen("---\na,b\n1,2\n", true);
    expect(saved).toBe('"---",\na,b\n1,2\n');
    expect(reopen(saved, true)).toBe(saved);
  });

  it("a header cell that differs from its column's ref is written back", () => {
    const saved = reopen("---\nheader: true\ncolumns:\n  - ref: prijs\n---\nPrijs incl. btw\n5\n");
    expect(saved.split("---\n").at(-1)).toBe("Prijs incl. btw\n5\n");
  });

  it("a column name YAML reads as a number is kept", () => {
    const saved = reopen("---\nheader: true\ncolumns:\n  - ref: a\n    name: 2024\n---\n2024\n5\n");
    expect(saved.split("---\n").at(-1)).toBe("2024\n5\n");
  });

  it("the Source view keeps a second column with the same header", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\nheader: true\n---\nx\n1\n", doc);
    const result = applySourceText(
      doc,
      "---\nycsv_version: 1\nheader: true\n---\nnaam,naam\nAnn,Bob\n",
    );
    expect(result.ok).toBe(true);
    expect(docToText(doc).split("---\n").at(-1)).toBe("naam,naam\nAnn,Bob\n");
  });

  it("a sheet key never overwrites the book key of the same name", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\ntitle: Boek\nheader: true\n---\nx\n1\n", doc);
    const id = sheetIds(doc)[0] as string;
    partsOf(sheetsOf(doc).get(id) as Y.Map<unknown>).meta.set("title", "Blad");
    const saved = docToText(doc);
    expect(saved).toContain("title: Boek");
    expect(saved).toContain("title: Blad");
    const again = new Y.Doc();
    textToDoc(saved, again);
    expect(docToText(again)).toBe(saved);
  });

  it("a stray quote inside a field does not swallow the next sheet", () => {
    const text = '---\nsheets:\n  - ref: a\n  - ref: b\n---\nx\n5"\n---\ny\n2\n';
    const saved = reopen(text);
    expect(saved).toContain('5"');
    expect(saved.split("---\n").at(-1)).toBe("y\n2\n");
  });

  it("a row of spaces is content, in the middle and at the end", () => {
    expect(reopen("x,y\n1,2\n   ,\n3,4\n  ,\n", true)).toBe("x,y\n1,2\n   ,\n3,4\n  ,\n");
  });
});

describe("a single sheet's tab colour and hidden flag", () => {
  it("survive a save and reopen (the `sheets:` form, §3.1)", () => {
    const doc = new Y.Doc();
    textToDoc("---\nycsv_version: 1\ncolumns:\n  - ref: a\n  - ref: b\n---\na,b\n1,2\n", doc);
    const id = sheetIds(doc)[0]!;
    partsOf(sheetsOf(doc).get(id)!).meta.set("tab_color", "#ff0000");
    const text = docToText(doc);
    expect(text).toContain("sheets:");
    const again = new Y.Doc();
    textToDoc(text, again);
    expect(new SheetView(again, sheetIds(again)[0]!).tabColor).toBe("#ff0000");
  });
});
