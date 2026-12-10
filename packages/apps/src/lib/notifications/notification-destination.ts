import type { NotificationInboxItem } from "@/lib/models/notifications-types";

const INVITE_TAG = "calendar.invite:";

/**
 * Where opening a notification goes: the one place that decides it, for the bell, the toasts
 * and the Home dashboard. Most rows open the `navigate` the server sent; a calendar invitation
 * opens Calendar with its invitations sidebar on that invitation (`/calendar?invite=<uid>`).
 */
export function notificationDestination(
  item: Pick<NotificationInboxItem, "domain" | "action" | "tag" | "navigate" | "data">,
): string {
  if (item.domain === "calendar" && item.action === "invite" && item.tag?.startsWith(INVITE_TAG)) {
    const uid = item.tag.slice(INVITE_TAG.length);
    if (uid) return `/calendar?invite=${encodeURIComponent(uid)}`;
  }
  // A reply to an invitation opens the event it is about (rows from before the server sent it).
  const uid = item.data?.uid;
  if (item.domain === "calendar" && item.action === "rsvp" && typeof uid === "string" && uid) {
    return `/calendar?event=${encodeURIComponent(uid)}`;
  }
  return item.navigate;
}

/**
 * An invitation row the dashboard makes up for an invitation that has no inbox row: its id is the
 * event uid, which no inbox row has, so there is nothing to mark read on the server.
 */
export function isInviteWithoutInboxRow(
  item: Pick<NotificationInboxItem, "id" | "domain" | "action" | "tag">,
): boolean {
  return (
    item.domain === "calendar" && item.action === "invite" && item.tag === `${INVITE_TAG}${item.id}`
  );
}
