/**
 * Gives lib's offline layer the editor's Y.Doc <-> text conversion (#2116).
 * lib may not import text-editor-core; this entry-point file wires it in.
 * The editor chunk loads on first use, not at startup.
 */
import { provideCollabContentCodec } from "@/lib/collab/collab-content-codec";
import { provideCollabDocumentShape } from "@/lib/collab/collab-document-shape";

provideCollabContentCodec(
  () => import("@/text-editor-core/docs-collab/docs-collab-editor-surface"),
);

// Spreadsheets (Sheets): a `.ycsv` or `.csv` room holds the workbook roots, never editor text.
provideCollabDocumentShape({
  id: "ycsv",
  extensions: ["ycsv"],
  load: () => import("@/sheets-core/src/collab/register").then((module) => module.ycsvShape),
});
// A `.csv` is seeded as plain CSV (spec §2.4): never frontmatter, also when it starts with `---`.
provideCollabDocumentShape({
  id: "csv",
  extensions: ["csv"],
  load: () => import("@/sheets-core/src/collab/register").then((module) => module.csvShape),
});
