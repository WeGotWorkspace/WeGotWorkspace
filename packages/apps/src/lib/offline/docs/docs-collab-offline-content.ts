import { openCollabPersistence } from "@/lib/collab/collab-room-backend";
import * as Y from "yjs";
import { loadCollabContentCodec } from "@/lib/collab/collab-content-codec";
import {
  loadCollabShapeForPath,
  markCollabShapeDoc,
  shapeHolding,
} from "@/lib/collab/collab-document-shape";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import { docsCollabReadNames, docsCollabRoomKey } from "@/lib/collab/docs-collab-persistence";
import { collabDocumentFormat, isYDocEmpty } from "@/lib/collab/docs-collab-utils";

async function readCollabRoomContent(roomKey: string, apiPath: string): Promise<string | null> {
  const ydoc = new Y.Doc();
  // A spreadsheet reads back as its file text, not as editor text.
  const shape = await loadCollabShapeForPath(apiPath).catch(() => null);
  if (shape) markCollabShapeDoc(ydoc, shape);
  const persistence = openCollabPersistence("docs", roomKey, ydoc);
  try {
    await persistence.whenSynced;
    const own = shapeHolding(shape, ydoc);
    if (own) return own.isEmpty(ydoc) ? null : own.read(ydoc);
    // An editor room, or one from before its file had a shape (a `.csv` Docs edited).
    if (shape ? ydoc.getXmlFragment("default").length === 0 : isYDocEmpty(ydoc)) return null;
    const format = collabDocumentFormat(apiPath);
    const { readContentFromYDoc } = await loadCollabContentCodec();
    return readContentFromYDoc(ydoc, format);
  } catch {
    return null;
  } finally {
    await persistence.destroy();
    ydoc.destroy();
  }
}

/**
 * Headlessly read markdown/text from a collab y-indexeddb room (no TipTap UI).
 * Tries the identity database when the cache knows the FileNode id, then the
 * path-keyed `:v2` name and pre-v2 names.
 */
export async function readCollabOfflineContent(apiPath: string): Promise<string | null> {
  const room = docsCollabRoomKey(apiPath);
  if (!room || !isDocsCollabEditablePath(room)) return null;

  for (const name of await docsCollabReadNames(room)) {
    const content = await readCollabRoomContent(name, apiPath);
    if (content != null) return content;
  }
  return null;
}
