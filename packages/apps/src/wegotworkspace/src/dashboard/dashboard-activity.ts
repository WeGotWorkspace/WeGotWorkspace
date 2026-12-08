import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { isMentionRow } from "@/notifications-core/src/mentions";

/** The sidebar's "Filter activity" choices: which inbox rows each one keeps. */
export const ACTIVITY_FILTERS = ["mentions", "invites", "shared", "assigned"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

export const ACTIVITY_FILTER_LABELS: Record<ActivityFilter, string> = {
  mentions: "Mentions",
  invites: "Invites",
  shared: "Shared with me",
  assigned: "Assigned to me",
};

/** Mentions are every `*.mentioned`; invites `calendar.invite`; shared every `*.shared`; assigned `tasks.assigned`. */
export function matchesActivityFilter(
  item: Pick<NotificationInboxItem, "domain" | "action">,
  filter: ActivityFilter,
): boolean {
  switch (filter) {
    case "mentions":
      return isMentionRow(item) || item.action === "mentioned";
    case "invites":
      return item.domain === "calendar" && item.action === "invite";
    case "shared":
      return item.action === "shared" || item.action === "list_shared";
    case "assigned":
      return item.domain === "tasks" && item.action === "assigned";
  }
}

export function countUnreadByFilter(
  items: readonly NotificationInboxItem[],
): Record<ActivityFilter, number> {
  const counts: Record<ActivityFilter, number> = {
    mentions: 0,
    invites: 0,
    shared: 0,
    assigned: 0,
  };
  for (const item of items) {
    if (item.readAt != null) continue;
    for (const filter of ACTIVITY_FILTERS) {
      if (matchesActivityFilter(item, filter)) counts[filter] += 1;
    }
  }
  return counts;
}
