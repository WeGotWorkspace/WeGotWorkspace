import { useEffect, useMemo, useState } from "react";
import { isAccountOriginPending, keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import { subscribeDriveRemoteChanges } from "@/lib/offline/drive/drive-file-node-push";
import { queryFileTreeTags } from "@/lib/files/tree-view/tree-view-query";
import type { FileTreeEntryFilter } from "@/lib/files/tree-view/tree-view-predicates";

/**
 * The tags in use on the device's file tree (#2402), for the sidebar's Tags section in Drive
 * and Docs. Reads again whenever the Drive cache changes in any tab. An external account keeps
 * no offline copy (#2840), so reading the tree would open a device database for it: no tags then.
 */
export function useFileTreeTags(username: string, entryFilter?: FileTreeEntryFilter): string[] {
  const [tags, setTags] = useState<string[]>([]);
  const filterKey = JSON.stringify(entryFilter ?? null);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the serialized key tracks the filter content
  const filter = useMemo(() => entryFilter, [filterKey]);
  // Re-evaluated on every render: the account's origin arrives with `GET /me`, after the first one.
  const noDeviceCopy = keepsNoOfflineCopy() || isAccountOriginPending();
  useEffect(() => {
    if (!username || noDeviceCopy) return undefined;
    let current = true;
    const read = () => {
      void queryFileTreeTags(username, filter).then(
        (next) => {
          if (current) setTags((previous) => (sameTags(previous, next) ? previous : next));
        },
        () => undefined,
      );
    };
    read();
    const off = subscribeDriveRemoteChanges(username, read);
    return () => {
      current = false;
      off();
    };
  }, [username, filter, noDeviceCopy]);
  return noDeviceCopy ? EMPTY_TAGS : tags;
}

const EMPTY_TAGS: string[] = [];

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}
