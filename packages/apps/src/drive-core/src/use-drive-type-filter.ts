import { useCallback, useState } from "react";
import { FILE_TYPE_GROUPS, type FileTypeGroup } from "@/lib/files/file-type-groups";

/** The header's file type filter: none chosen is All files; folders always show. */
export function useDriveTypeFilter() {
  const [typeFilter, setTypeFilter] = useState<ReadonlySet<FileTypeGroup>>(() => new Set());
  const toggleTypeFilter = useCallback((group: FileTypeGroup) => {
    setTypeFilter((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      // Every type chosen is the same list as All files.
      return next.size === FILE_TYPE_GROUPS.length ? new Set() : next;
    });
  }, []);
  const clearTypeFilter = useCallback(() => setTypeFilter(new Set()), []);
  return { typeFilter, toggleTypeFilter, clearTypeFilter };
}
