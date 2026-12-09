import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Bell,
  BellOff,
  BellRing,
  Check,
  CheckCheck,
  LayoutGrid,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Button, IconButton } from "@/button/src/button";
import { DropdownMenu } from "@/menu-dropdown/src/dropdown-menu";
import { CollectionGhostButton } from "@/ui/collection-ghost-select";
import { Tag } from "@/tag/src/tag";
import { WorkspaceAppIcon } from "@/lib/workspace-app-icon";
import type { WorkspaceAppId } from "@/lib/workspace-app-icons";
import {
  formatNotificationRelativeTime,
  notificationInboxAppId,
  notificationHiddenByProjectLabel,
  notificationInboxDomainLabel,
} from "@/notifications-core/src/notification-inbox-row-meta";
import { NotificationItemContent } from "@/notifications-core/src/notification-item";
import {
  NOTIFICATION_SCOPE_STORAGE_KEY,
  notificationInProjectScope,
  readNotificationScope,
  storeNotificationScope,
  type NotificationScope,
} from "@/notifications-core/src/notification-scope";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import { useSelectedProjectIds } from "@/lib/projects/use-project-filter";
import { useInboxBadgePulseAttr } from "@/lib/notifications/use-inbox-badge-pulse";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import "@/notifications-core/src/notification-inbox-tray.css";

export type NotificationInboxTrayProps = {
  items: readonly NotificationInboxItem[];
  unreadCount: number;
  onOpenItem: (item: NotificationInboxItem) => void;
  onMarkAllRead?: () => void;
  onEnablePush?: () => void;
  pushEnabled?: boolean;
  soundMuted?: boolean;
  onToggleSoundMute?: () => void;
  /** From inbox context — restarts the unread badge pulse when it increments. */
  unreadArrivalNonce?: number;
  /**
   * The app the user is in. When set, the header offers "All apps" vs this app.
   * Omit on home and in apps that raise no notifications.
   */
  currentAppId?: WorkspaceAppId;
  /** Marks the matching unread rows read; used by "Mark all as read" in the app scope. */
  onMarkReadWhere?: (match: (item: NotificationInboxItem) => boolean) => void;
  /** Where the tray opens from the bell: below it (sidebar header) or beside it (app rail). */
  popoverSide?: "bottom" | "right";
  /**
   * The Projects the suite's Project filter keeps (null: all). Defaults to the filter itself;
   * a row of another Project is left out of the list and the count, never marked read.
   */
  projectIds?: readonly string[] | null;
};

type InboxScope = NotificationScope;

export function NotificationInboxTray({
  items,
  unreadCount,
  onOpenItem,
  onMarkAllRead,
  onEnablePush,
  pushEnabled = false,
  soundMuted = false,
  onToggleSoundMute,
  unreadArrivalNonce = 0,
  currentAppId,
  onMarkReadWhere,
  popoverSide = "bottom",
  projectIds: projectIdsProp,
}: NotificationInboxTrayProps) {
  const filterProjectIds = useSelectedProjectIds();
  const projectIds = projectIdsProp === undefined ? filterProjectIds : projectIdsProp;
  const [storedScope, setStoredScope] = useState<InboxScope>(readNotificationScope);
  // One setting per browser: another tab's pick shows here too, as it already
  // decides this tab's toasts and chime.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === NOTIFICATION_SCOPE_STORAGE_KEY) {
        setStoredScope(readNotificationScope());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  const scope: InboxScope = currentAppId ? storedScope : "all";
  const projectItems = useMemo(
    () => items.filter((item) => notificationInProjectScope(item, projectIds)),
    [items, projectIds],
  );
  const hiddenByProject = items.length - projectItems.length;
  const hiddenUnreadByProject =
    items.filter((item) => item.readAt == null).length -
    projectItems.filter((item) => item.readAt == null).length;
  const appItems = useMemo(
    () =>
      currentAppId
        ? projectItems.filter((item) => notificationInboxAppId(item) === currentAppId)
        : projectItems,
    [projectItems, currentAppId],
  );
  const appUnreadCount = useMemo(
    () => appItems.filter((item) => item.readAt == null).length,
    [appItems],
  );
  const shownItems = scope === "app" ? appItems : projectItems;
  const shownUnreadCount =
    scope === "app" ? appUnreadCount : Math.max(0, unreadCount - hiddenUnreadByProject);
  const currentAppName = currentAppId ? notificationInboxDomainLabel(currentAppId) : "";
  // The bell counts what the tray lists: every app, or only this one.
  const unreadScopeLabel =
    scope === "app"
      ? `${shownUnreadCount} unread in ${currentAppName}`
      : `${shownUnreadCount} unread`;
  const unreadLabel =
    shownUnreadCount > 0 ? `Notifications (${unreadScopeLabel})` : "Notifications";
  const label = soundMuted ? `${unreadLabel}, sound muted` : unreadLabel;
  // Rows the Project filter hides stay unread, so "all" can no longer mean every row.
  const markAllIsSafe = hiddenByProject === 0;
  const canMarkShownRead =
    scope === "app" || !markAllIsSafe ? Boolean(onMarkReadWhere) : Boolean(onMarkAllRead);
  const pickScope = (next: InboxScope) => {
    setStoredScope(next);
    storeNotificationScope(next);
  };
  const markShownRead = () => {
    if (scope === "app" && currentAppId) {
      onMarkReadWhere?.(
        (item) =>
          notificationInboxAppId(item) === currentAppId &&
          notificationInProjectScope(item, projectIds),
      );
      return;
    }
    if (!markAllIsSafe) {
      onMarkReadWhere?.((item) => notificationInProjectScope(item, projectIds));
      return;
    }
    onMarkAllRead?.();
  };
  const pulseAttr = useInboxBadgePulseAttr(unreadArrivalNonce);
  const showPushToggle = Boolean(onEnablePush) && !pushEnabled;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton
          icon={soundMuted ? <BellOff aria-hidden /> : <Bell aria-hidden />}
          label={label}
          variant="outline"
          size="md"
          showTooltip={false}
          className="notification-inbox-tray__trigger"
          data-count={shownUnreadCount > 0 ? String(shownUnreadCount) : undefined}
          data-pulse={pulseAttr}
          data-muted={soundMuted ? "" : undefined}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side={popoverSide}
        // Keeps the phone-width tray (see CSS) an even 8px off both screen edges.
        collisionPadding={8}
        frost
        className="notification-inbox-tray__popover"
        aria-label="Notifications"
        onOpenAutoFocus={(event) => {
          // Keep focus on the bell; autofocusing Mark all as read would move focus off the trigger.
          event.preventDefault();
        }}
      >
        <div className="notification-inbox-tray__header">
          <h2 className="notification-inbox-tray__heading">
            {/* The same count as the bell's badge: what this tray lists as unread. */}
            {shownUnreadCount > 0 ? `Notifications (${shownUnreadCount})` : "Notifications"}
          </h2>
          <div className="notification-inbox-tray__header-actions">
            {showPushToggle ? (
              <IconButton
                icon={<BellRing aria-hidden />}
                label="Enable alerts"
                variant="ghost"
                size="sm"
                onClick={onEnablePush}
              />
            ) : null}
            {onToggleSoundMute ? (
              <IconButton
                icon={soundMuted ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}
                label={soundMuted ? "Unmute notification sound" : "Mute notification sound"}
                variant="ghost"
                size="sm"
                onClick={onToggleSoundMute}
              />
            ) : null}
            {currentAppId ? (
              <DropdownMenu
                align="end"
                trigger={
                  <CollectionGhostButton
                    className="notification-inbox-tray__scope"
                    aria-label={
                      scope === "app"
                        ? `Showing ${currentAppName} notifications, change`
                        : "Showing notifications from all apps, change"
                    }
                    leading={
                      scope === "app" ? (
                        <WorkspaceAppIcon
                          appId={currentAppId}
                          className="notification-inbox-tray__scope-icon"
                        />
                      ) : (
                        <LayoutGrid className="notification-inbox-tray__scope-icon" aria-hidden />
                      )
                    }
                    label={null}
                  />
                }
                items={[
                  {
                    id: "all",
                    label: "All apps",
                    icon: <LayoutGrid className="size-4" aria-hidden />,
                    badge: unreadCount > 0 ? unreadCount : undefined,
                    checked: scope === "all",
                    selected: scope === "all",
                    onClick: () => pickScope("all"),
                  },
                  {
                    id: "app",
                    // Not the app's name: the choice sticks while the app changes.
                    label: "Current app",
                    icon: (
                      <WorkspaceAppIcon appId={currentAppId} className="size-4 rounded-[4px]" />
                    ),
                    badge: appUnreadCount > 0 ? appUnreadCount : undefined,
                    checked: scope === "app",
                    selected: scope === "app",
                    onClick: () => pickScope("app"),
                  },
                ]}
              />
            ) : null}
          </div>
        </div>
        {shownItems.length === 0 ? (
          <p className="notification-inbox-tray__empty">
            {scope === "app" ? `Nothing in ${currentAppName} yet.` : "You're all caught up."}
          </p>
        ) : (
          <ul className="notification-inbox-tray__list">
            {shownItems.map((item) => (
              <NotificationInboxRow
                key={item.id}
                item={item}
                onOpenItem={onOpenItem}
                showUnreadDot={false}
                onMarkRead={
                  onMarkReadWhere
                    ? (target) => onMarkReadWhere((candidate) => candidate.id === target.id)
                    : undefined
                }
              />
            ))}
          </ul>
        )}
        {hiddenByProject > 0 ? (
          <p className="notification-inbox-tray__hidden">
            {notificationHiddenByProjectLabel(hiddenByProject)}
          </p>
        ) : null}
        <div className="notification-inbox-tray__footer">
          <span className="notification-inbox-tray__hint" aria-hidden>
            Esc to dismiss
          </span>
          {canMarkShownRead ? (
            <Button
              icon={<CheckCheck aria-hidden />}
              label="Mark all as read"
              className="shrink-0"
              variant="outline"
              size="sm"
              onClick={markShownRead}
              disabled={shownUnreadCount === 0}
            />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function NotificationInboxRow({
  item,
  onOpenItem,
  onMarkRead,
  actions,
  showUnreadDot = true,
  moreCount = 0,
}: {
  item: NotificationInboxItem;
  onOpenItem: (item: NotificationInboxItem) => void;
  /** Marks this one row read without opening it. */
  onMarkRead?: (item: NotificationInboxItem) => void;
  /** Controls under the text (an RSVP, a reaction): the host decides what a row can be answered with. */
  actions?: ReactNode;
  /** The bell marks unread with a dot; a page that dims read rows can do without it. */
  showUnreadDot?: boolean;
  /** Messages grouped under this row (a channel's run of chat): shown as a "+ N more" tag. */
  moreCount?: number;
}) {
  const unread = item.readAt == null;
  const appId = notificationInboxAppId(item);
  const time = formatNotificationRelativeTime(item.createdAt);
  const absoluteTime =
    item.createdAt && !Number.isNaN(Date.parse(item.createdAt))
      ? new Date(item.createdAt).toLocaleString()
      : undefined;

  return (
    <li
      className="notification-inbox-tray__row"
      data-unread={unread ? "true" : "false"}
      data-app={appId}
      data-grouped={moreCount > 0 ? "true" : undefined}
    >
      <button
        type="button"
        className="notification-inbox-tray__open"
        onClick={() => onOpenItem(item)}
      >
        {showUnreadDot ? <span className="notification-inbox-tray__dot" aria-hidden /> : null}
        <NotificationItemContent item={item} srPrefix={unread ? "Unread." : undefined} />
      </button>
      {/* Own column: the text stops short of it, so the button never covers a word. */}
      <span className="notification-inbox-tray__aside">
        {/* The "+ N more" tag sits beside the time, so the column keeps the height of a plain row. */}
        <span className="notification-inbox-tray__meta">
          {moreCount > 0 ? <Tag label={`+ ${moreCount} more`} /> : null}
          {time ? (
            <time
              className="notification-inbox-tray__time"
              dateTime={item.createdAt ?? undefined}
              title={absoluteTime}
            >
              {time}
            </time>
          ) : null}
        </span>
        {unread && onMarkRead ? (
          <IconButton
            icon={<Check aria-hidden />}
            label="Mark as read"
            variant="ghost"
            size="sm"
            className="notification-inbox-tray__read"
            onClick={() => onMarkRead(item)}
          />
        ) : null}
      </span>
      {actions ? <div className="notification-inbox-tray__actions">{actions}</div> : null}
    </li>
  );
}
