import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { loadCollabContentCodec } from "@/lib/collab/collab-content-codec";
import { loadCollabShapeForPath, markCollabShapeDoc } from "@/lib/collab/collab-document-shape";
import { isDocsCollabEditablePath } from "@/lib/files/docs-collab-text-files";
import { docsCollabReadNames, docsCollabRoomKey } from "@/lib/collab/docs-collab-persistence";
import { collabDocumentFormat, isYDocEmpty } from "@/lib/collab/docs-collab-utils";

async function readCollabRoomContent(roomKey: string, apiPath: string): Promise<string | null> {
  const ydoc = new Y.Doc();
  // A spreadsheet reads back as its file text, not as editor text.
  const shape = await loadCollabShapeForPath(apiPath).catch(() => null);
  if (shape) markCollabShapeDoc(ydoc, shape);
  const persistence = new IndexeddbPersistence(roomKey, ydoc);
  try {
    await persistence.whenSynced;
    if (isYDocEmpty(ydoc)) return null;
    if (shape) return shape.read(ydoc);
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
