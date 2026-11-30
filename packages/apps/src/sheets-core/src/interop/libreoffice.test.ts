import { describe, expect, test } from "vitest";
import * as Y from "yjs";
import { textToDoc } from "../model/file";
import { parseCsv } from "../ycsv/csv";
import { hasSoffice, recalculatedCsv } from "./__tests__/fixtures/libreoffice";
import { loadFixture } from "./__tests__/fixtures/load-fixture";
import { docToXlsx } from "./export";
import { importSpreadsheet } from "./import";

/**
 * #2444 round trip: the spike 11 workbook is imported, exported as XLSX, and LibreOffice
 * recalculates both files. Every value must match. Skipped where LibreOffice is missing;
 * locally: `brew install --cask libreoffice`, then run this file.
 */
/**
 * The CSV filter writes what a cell shows. Per-cell number formats are not imported (only a
 * column's type is), so compare values: dates as serials, percentages as fractions.
 */
function normal(text: string): string {
  const us = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = us
    ? Date.UTC(Number(us[3]), Number(us[1]) - 1, Number(us[2]))
    : iso
      ? Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))
      : null;
  if (date !== null) return String(date / 86_400_000 + 25_569);
  const pct = /^(-?[\d.]+)%$/.exec(text);
  if (pct) return String(Number(pct[1]) / 100);
  return text;
}

describe.skipIf(!hasSoffice())("XLSX export through LibreOffice", () => {
  test("every recalculated value matches the source workbook", async () => {
    const source = loadFixture("studio.libreoffice.xlsx");
    const { text } = await importSpreadsheet(source, "studio.xlsx");
    const doc = new Y.Doc();
    textToDoc(text, doc);
    const { bytes } = await docToXlsx(doc);
    const before = recalculatedCsv(new Uint8Array(source), "xlsx");
    const after = recalculatedCsv(bytes, "xlsx");
    const diffs: string[] = [];
    let compared = 0;
    for (const [sheet, csv] of Object.entries(before)) {
      const a = parseCsv(csv);
      const b = parseCsv(after[sheet] ?? "");
      a.forEach((row, r) =>
        row.forEach((value, c) => {
          if (value === "") return;
          // TODAY() moves with the clock; skip it.
          if (/^\d{4}-\d{2}-\d{2}$/.test(value) && sheet.startsWith("Q1") && r === 25) return;
          compared += 1;
          const other = b[r]?.[c] ?? "";
          if (normal(other) !== normal(value))
            diffs.push(`${sheet} r${r + 1}c${c + 1}: ${value} → ${other}`);
        }),
      );
    }
    expect(compared).toBeGreaterThan(100);
    expect(diffs).toEqual([]);
  }, 180_000);
});
