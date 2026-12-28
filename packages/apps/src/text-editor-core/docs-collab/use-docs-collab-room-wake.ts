import { useEffect } from "react";
import { registerMeshCheckNowPort } from "@/lib/jmap-client/push/mesh-check-now";
import { DocsCollabRoomWake } from "./docs-collab-room-wake";
import type { DocsCollabSessionRefs } from "./docs-collab-types";

/**
 * While this tab has the document joined, its collab room is a wake room (#2983): a thread
 * reply or mention written here wakes everyone with the document open, and a wake from them
 * makes this browser's bell read early. Only the tab that holds the mesh sends; another tab of
 * the document asks it over the tab channel.
 */
export function useDocsCollabRoomWake({
  refs,
  room,
  username,
  joined,
}: {
  refs: DocsCollabSessionRefs;
  room: string;
  username: string | null | undefined;
  joined: boolean;
}): void {
  useEffect(() => {
    if (!joined) return;
    const wake = new DocsCollabRoomWake({
      room,
      selfUsername: () => username ?? null,
      broadcast: (msg) => {
        const tabSync = refs.tabSyncRef.current;
        const mesh = refs.meshRef.current;
        if (!mesh || (tabSync && !tabSync.isMeshLeader())) return false;
        mesh.broadcast(msg);
        return true;
      },
      forwardToMeshTab: () => refs.tabSyncRef.current?.requestWake(),
    });
    refs.roomWakeRef.current = wake;
    const unregister = registerMeshCheckNowPort(wake);
    return () => {
      unregister();
      if (refs.roomWakeRef.current === wake) refs.roomWakeRef.current = null;
      wake.dispose();
    };
  }, [joined, refs, room, username]);
}
