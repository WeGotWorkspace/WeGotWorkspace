import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { keepsNoOfflineCopy } from "@/lib/api/wgw/external-account";
import { useLivePull } from "@/lib/live/use-live-pull";
import { refreshMeetChatDirectoryCache } from "@/lib/offline/meet-chat/meet-chat-hybrid-operations";

/**
 * Keeps the Project DM rail in step with the server (#2841). The rail is the directory, so a
 * removed person has to leave it: a destroyed channel and the Projects push both re-read it.
 * Removing a collaborator bumps the Team marker and deletes no member DM collection, so a member
 * gets no destroyed channel; the Projects push is what tells the rail to re-read the directory.
 * Returns the handler for a destroyed channel.
 */
export function useMeetChatDirectoryRefresh({
  username,
  enabled,
  patchFromCache,
}: {
  username: string | null | undefined;
  enabled: boolean;
  patchFromCache: () => Promise<void>;
}): () => Promise<void> {
  const reread = async () => {
    if (!username) return;
    await refreshMeetChatDirectoryCache(username);
    await patchFromCache();
  };
  const tracked = Boolean(username) && wgwLiveApiEnabled() && !keepsNoOfflineCopy();
  useLivePull("Projects", reread, { enabled: tracked && enabled });
  return async () => {
    if (tracked) await reread();
  };
}
