import {
  registerCollabDocumentShape,
  type CollabDocumentShape,
} from "@/lib/collab/collab-document-shape";
import { YCSV_SHAPE_ID, isYcsvEmpty, readYcsv, recognisesYcsv, seedYcsv } from "./shape";

/** The `ycsv` shape: `.ycsv` files and plain `.csv` (spec §2.4), both edited in Sheets. */
export const ycsvShape: CollabDocumentShape = {
  id: YCSV_SHAPE_ID,
  recognises: recognisesYcsv,
  isEmpty: isYcsvEmpty,
  read: readYcsv,
  seed: (target, text, { origin, salt }) => seedYcsv(target, text, { origin, salt }),
  compressSidecar: true,
};

let registered = false;

/**
 * Registers the `ycsv` document shape with the shared collab session once. The Sheets
 * app calls it before it joins a room; the session then seeds, reads and saves the
 * workbook roots instead of the Docs editor fragment.
 */
export function registerYcsvShape(): void {
  if (registered) return;
  registered = true;
  registerCollabDocumentShape(ycsvShape);
}
