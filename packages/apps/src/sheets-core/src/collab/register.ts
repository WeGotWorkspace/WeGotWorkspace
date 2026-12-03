import {
  registerCollabDocumentShape,
  type CollabDocumentShape,
} from "@/lib/collab/collab-document-shape";
import {
  CSV_SHAPE_ID,
  YCSV_SHAPE_ID,
  isYcsvEmpty,
  readYcsv,
  recognisesYcsv,
  seedYcsv,
} from "./shape";
import { restoreWorkbookToText } from "./restore-ycsv";

/** The `ycsv` shape: `.ycsv` files, edited in Sheets. */
export const ycsvShape: CollabDocumentShape = {
  id: YCSV_SHAPE_ID,
  recognises: recognisesYcsv,
  isEmpty: isYcsvEmpty,
  read: readYcsv,
  seed: (target, text, { origin, salt }) => seedYcsv(target, text, { origin, salt }),
  restore: (doc, text, { idSalt }) => void restoreWorkbookToText(doc, text, { idSalt }),
  compressSidecar: true,
};

/**
 * The `csv` shape: a plain `.csv` (spec §2.4). The same workbook roots and file text; only
 * the seed differs, as a `.csv` never has frontmatter (also when its first line is `---`).
 */
export const csvShape: CollabDocumentShape = {
  ...ycsvShape,
  id: CSV_SHAPE_ID,
  seed: (target, text, { origin, salt }) =>
    seedYcsv(target, text, { origin, salt, plainCsv: true }),
};

let registered = false;

/**
 * Registers the `ycsv` and `csv` document shapes with the shared collab session once. The Sheets
 * app calls it before it joins a room; the session then seeds, reads and saves the
 * workbook roots instead of the Docs editor fragment.
 */
export function registerYcsvShape(): void {
  if (registered) return;
  registered = true;
  registerCollabDocumentShape(ycsvShape);
  registerCollabDocumentShape(csvShape);
}
