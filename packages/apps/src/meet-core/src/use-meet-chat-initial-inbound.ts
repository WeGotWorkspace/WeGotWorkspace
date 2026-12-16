import { useEffect, useRef } from "react";

import { wgwLiveApiEnabled } from "@/lib/api/wgw/http";
import { getMeetChatSyncRunner } from "@/lib/offline/meet-chat/meet-chat-hybrid-operations";

/**
 * Inbound catch-up after first paint: cache (channels + directory) already
 * mounted the workspace. Flush + REST history must not block the DM rail.
 */
export function useMeetChatInitialInbound(args: {
  username: string | null;
  online: boolean;
  ready: boolean;
  applyInboundRefresh: () => Promise<void>;
  startHistoryCatchUp: () => void;
}) {
  const { username, online, ready } = args;
  const applyInboundRefreshRef = useRef(args.applyInboundRefresh);
  applyInboundRefreshRef.current = args.applyInboundRefresh;
  const startHistoryCatchUpRef = useRef(args.startHistoryCatchUp);
  startHistoryCatchUpRef.current = args.startHistoryCatchUp;
  const didInitialInboundRef = useRef(false);
  useEffect(() => {
    didInitialInboundRef.current = false;
  }, [username]);

  useEffect(() => {
    if (!username || !online || !ready) return;
    if (typeof window === "undefined") return;
    if (!wgwLiveApiEnabled()) return;
    if (didInitialInboundRef.current) return;
    didInitialInboundRef.current = true;
    let cancelled = false;
    void getMeetChatSyncRunner(username)
      .flush()
      .then(() => {
        if (cancelled) return;
        return applyInboundRefreshRef.current();
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) startHistoryCatchUpRef.current();
      });
    return () => {
      cancelled = true;
    };
  }, [username, online, ready]);
}
