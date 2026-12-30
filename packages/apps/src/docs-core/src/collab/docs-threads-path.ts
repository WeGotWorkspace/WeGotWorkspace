import { normalizeApiVirtualPath } from "@/lib/files/api-path";

/** Drive virtual path (leading slash): the `subjectId` of a Docs file's `ThreadEntry` threads. */
export function docsThreadsPathFromRoom(room: string | undefined | null): string | null {
  const trimmed = room?.trim();
  if (!trimmed) return null;
  return normalizeApiVirtualPath(trimmed);
}
