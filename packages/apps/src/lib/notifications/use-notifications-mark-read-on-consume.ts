import { useEffect, useRef } from "react";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import type { NotificationCarrier } from "@/lib/notifications/notification-consumers";
import {
  useNotificationsInbox,
  type NotificationsInboxValue,
} from "@/lib/notifications/notifications-inbox-context";
import {
  notificationMatchesDocsSharedPath,
  notificationMatchesNavigate,
} from "@/lib/notifications/notification-consume-match";

export type UseNotificationsMarkReadOnConsumeArgs = {
  /** Meet (or other) inbox navigate for the focused surface. */
  navigate?: string | null;
  /** Docs/Drive API path for docs.shared rows (navigate alone is only /docs|/drive). */
  docsApiPath?: string | null;
  /**
   * False while the Meet transcript is scrolled up. Default true so Docs and
   * fully-caught-up Meet callers mark immediately.
   */
  caughtUp?: boolean;
  /**
   * Carries matched rows with the surface's own request instead of
   * `POST /notifications/ack` (#2986): Meet passes its read-marker post.
   */
  carry?: NotificationCarrier;
};

function matcher(
  navigate: string | null | undefined,
  docsApiPath: string | null | undefined,
  caughtUp: boolean,
): ((item: NotificationInboxItem) => boolean) | null {
  if (!caughtUp) return null;
  if (!navigate && !docsApiPath) return null;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return null;
  return (item) => {
    if (navigate && notificationMatchesNavigate(item, navigate)) return true;
    if (docsApiPath && notificationMatchesDocsSharedPath(item, docsApiPath)) return true;
    return false;
  };
}

function markIfVisible(
  markReadWhere: NotificationsInboxValue["markReadWhere"] | undefined,
  match: ((item: NotificationInboxItem) => boolean) | null,
  carry: NotificationCarrier | undefined,
): void {
  if (!match || !markReadWhere) return;
  void markReadWhere(match, carry);
}

/**
 * When the user is viewing the destination a suite notification points at,
 * mark matching unread inbox rows read (channel open / doc open), same intent
 * as chat read markers — scoped, not “whole app”.
 */
export function useNotificationsMarkReadOnConsume({
  navigate = null,
  docsApiPath = null,
  caughtUp = true,
  carry,
}: UseNotificationsMarkReadOnConsumeArgs): void {
  const inbox = useNotificationsInbox();
  const markReadWhere = inbox?.markReadWhere;
  const registerConsumer = inbox?.registerConsumer;
  const items = inbox?.items;
  const markRef = useRef(markReadWhere);
  markRef.current = markReadWhere;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const docsRef = useRef(docsApiPath);
  docsRef.current = docsApiPath;
  const caughtUpRef = useRef(caughtUp);
  caughtUpRef.current = caughtUp;
  const carryRef = useRef(carry);
  carryRef.current = carry;

  // Rows already in the tray when the surface opens or catches up.
  useEffect(() => {
    markIfVisible(markRef.current, matcher(navigate, docsApiPath, caughtUp), carryRef.current);
  }, [markReadWhere, navigate, docsApiPath, caughtUp, items]);

  // Rows that arrive while the user looks: read before the tray and the local-ack see them.
  useEffect(() => {
    if (!registerConsumer) return;
    return registerConsumer({
      match: (item) =>
        matcher(navigateRef.current, docsRef.current, caughtUpRef.current)?.(item) ?? false,
      // Without a carrier (Docs) the rows go straight to the ack queue.
      get carry() {
        const carry = carryRef.current;
        return carry ? (ids: string[]) => carry(ids) : undefined;
      },
    });
  }, [registerConsumer]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      markIfVisible(
        markRef.current,
        matcher(navigateRef.current, docsRef.current, caughtUpRef.current),
        carryRef.current,
      );
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
}
