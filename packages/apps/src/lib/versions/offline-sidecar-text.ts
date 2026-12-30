import * as Y from "yjs";
import { loadCollabContentCodec } from "@/lib/collab/collab-content-codec";
import { loadCollabShapeForPath, markCollabShapeDoc } from "@/lib/collab/collab-document-shape";
import { collabDocumentFormat, SERVER_ORIGIN } from "@/lib/collab/docs-collab-utils";

/**
 * The stored-text form (Markdown, or `.ycsv` for a sheet) of a sidecar alone,
 * not of the local copy with its unsaved edits. Builds a headless editor and
 * serialises the whole document, so it runs only when a checkpoint of that
 * document needs its base (#3307), never during background body sync.
 */
export async function textOfSidecar(room: string, update: Uint8Array): Promise<string> {
  const shape = await loadCollabShapeForPath(room);
  const scratch = new Y.Doc();
  try {
    if (shape) markCollabShapeDoc(scratch, shape);
    Y.applyUpdate(scratch, update, SERVER_ORIGIN);
    if (shape) return shape.read(scratch);
    const codec = await loadCollabContentCodec();
    return codec.readContentFromYDoc(scratch, collabDocumentFormat(room));
  } finally {
    scratch.destroy();
  }
}
