import { useCallback, useEffect, useMemo, useState } from "react";
import type { DriveFile } from "@/lib/files/drive-models";

/**
 * Tags a person just changed, shown at once while the file tree re-reads (#2402). The list is
 * read from the local tree, which re-reads after each write; on a big tree that takes a moment,
 * so the chips and the tag dialog follow the click from here instead. An override goes away
 * when the rows catch up, or when its write failed.
 */
export function useTagOverrides(files: DriveFile[]) {
  const [overrides, setOverrides] = useState<ReadonlyMap<string, readonly string[]>>(new Map());

  const effective = useMemo<DriveFile[]>(
    () =>
      overrides.size === 0
        ? files
        : files.map((file) => {
            const tags = overrides.get(file.id);
            return tags ? { ...file, tags: [...tags] } : file;
          }),
    [files, overrides],
  );

  useEffect(() => {
    if (overrides.size === 0) return;
    const byId = new Map(files.map((file) => [file.id, file]));
    const caughtUp = [...overrides].filter(([id, tags]) => {
      const file = byId.get(id);
      return !file || sameTags(file.tags, tags);
    });
    if (caughtUp.length === 0) return;
    setOverrides((current) => {
      const next = new Map(current);
      for (const [id] of caughtUp) next.delete(id);
      return next;
    });
  }, [files, overrides]);

  const set = useCallback((entries: ReadonlyMap<string, readonly string[]>) => {
    setOverrides((current) => new Map([...current, ...entries]));
  }, []);
  const clear = useCallback((ids: readonly string[]) => {
    setOverrides((current) => {
      const next = new Map(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);

  return { files: effective, set, clear };
}

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag) => b.includes(tag));
}
