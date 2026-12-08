import { useEffect, useMemo, useState, type ReactElement } from "react";
import { Activity, LayoutGrid, Sun } from "lucide-react";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { AppSidebar } from "@/app-sidebar/src/app-sidebar";
import { Button } from "@/button/src/button";
import { FileTypeFilter } from "@/file-type-filter/src/file-type-filter";
import type { MenuItemProps } from "@/menu-item/src/menu-item";
import { NotificationInboxRow } from "@/notifications-core/src/notification-inbox-tray";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { CollectionColorDot } from "@/ui/collection-color-dot";
import { Tag } from "@/tag/src/tag";
import { groupChatNotifications } from "@/notifications-core/src/group-chat-notifications";
import type { NotificationInboxItem } from "@/lib/models/notifications-types";
import {
  NotificationQuickActions,
  type QuickRespond,
} from "@/notifications-core/src/notification-quick-actions";
import { ViewHeader } from "@/view-header/src/view-header";
import {
  WorkspaceAppLayout,
  WorkspaceSidebarAccountFooter,
} from "@/workspace-shell/src/workspace-app-layout";
import { WorkspaceAppIcon } from "@/lib/workspace-app-icon";
import { useDocumentTitle } from "@/lib/document-title";
import {
  ACTIVITY_FILTERS,
  ACTIVITY_FILTER_LABELS,
  matchesActivityFilter,
  type ActivityFilter,
} from "@/wegotworkspace/src/dashboard/dashboard-activity";
import {
  dashboardViewFromPathname,
  validateDashboardRouteSearch,
  type DashboardView,
} from "@/wegotworkspace/src/dashboard/dashboard-route";
import type { DashboardRow } from "@/wegotworkspace/src/dashboard/dashboard-model";
import { useDashboardData } from "@/wegotworkspace/src/dashboard/use-dashboard-data";
import "@/wegotworkspace/src/dashboard/dashboard.css";

const VIEW_LABELS: Record<DashboardView, string> = {
  overview: "Overview",
  activity: "Activity",
  today: "Today",
};

/** The clock the dashboard reads "now" from: ended meetings drop off within a minute. */
function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export function dashboardGreeting(now: Date, name: string): string {
  const hour = now.getHours();
  const part =
    hour < 6
      ? "Good night"
      : hour < 12
        ? "Good morning"
        : hour < 18
          ? "Good afternoon"
          : "Good evening";
  return name ? `${part}, ${name}` : part;
}

function DashboardRowItem({ row }: { row: DashboardRow }): ReactElement {
  const router = useRouter();
  const open = () => {
    if (row.onOpen) row.onOpen();
    else router.history.push(row.href);
  };
  const join = () => {
    if (!row.joinHref) return;
    if (row.joinHref.startsWith("/")) router.history.push(row.joinHref);
    else window.open(row.joinHref, "_blank", "noopener,noreferrer");
  };
  return (
    <li className="dashboard__row" data-unread={row.unread ? "" : undefined}>
      <a
        className="dashboard__row-link"
        href={row.href}
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          open();
        }}
      >
        <WorkspaceAppIcon appId={row.appId} className="dashboard__icon" variant="switch-trigger" />
        <span className="dashboard__row-title">{row.title}</span>
        {row.detail ? (
          <span className="dashboard__row-detail" data-tone={row.tone}>
            {row.detail}
          </span>
        ) : null}
      </a>
      {row.source ? (
        <span className="dashboard__row-source">
          {row.source.color ? <CollectionColorDot color={row.source.color} /> : null}
          <span className="dashboard__row-source-name">{row.source.label}</span>
        </span>
      ) : null}
      {QUICK_ACTIONS && row.actions ? (
        <span className="dashboard__row-actions">
          {row.actions.map((action) => (
            <Button
              key={action.label}
              variant={action.primary ? "primary" : "stroke"}
              size="sm"
              label={action.label}
              onClick={action.onClick}
            />
          ))}
        </span>
      ) : QUICK_ACTIONS && row.joinHref ? (
        <Button variant="stroke" size="sm" label="Join" onClick={join} />
      ) : row.tag ? (
        <Tag label={row.tag} tone="pending" />
      ) : row.meta ? (
        <span className="dashboard__row-meta">{row.meta}</span>
      ) : null}
    </li>
  );
}

function DashboardSection({
  title,
  rows,
}: {
  title: string;
  rows: readonly DashboardRow[];
}): ReactElement | null {
  // Nothing to show is no section: the page is a glance, not a list of empty boxes.
  if (rows.length === 0) return null;
  return (
    <section className="dashboard__section" aria-label={title}>
      <h2 className="dashboard__section-title">{title}</h2>
      <ul
        className={
          rows.some((row) => row.item)
            ? "dashboard__rows dashboard__activity notification-inbox-tray__list"
            : "dashboard__rows"
        }
      >
        {rows.map((row) =>
          row.item ? (
            // A notification is the same row everywhere: Activity, the bell and these sections.
            <NotificationInboxRow
              key={row.id}
              item={row.item}
              onOpenItem={() => row.onOpen?.()}
              showUnreadDot={false}
              moreCount={row.more}
            />
          ) : (
            <DashboardRowItem key={row.id} row={row} />
          ),
        )}
      </ul>
    </section>
  );
}

/** An Activity row's quick answer; the check marks it read, Reply opens it. */
function ActivityQuick({
  item,
  quickFor,
  markRead,
  openItem,
}: {
  item: NotificationInboxItem;
  quickFor: (item: NotificationInboxItem) => QuickRespond | undefined;
  markRead: (item: NotificationInboxItem) => void;
  openItem: (item: NotificationInboxItem) => void;
}): ReactElement | null {
  const quick = quickFor(item);
  if (!quick) return null;
  return (
    <NotificationQuickActions
      quick={quick}
      read={item.readAt != null}
      onMarkRead={() => markRead(item)}
      onReply={() => openItem(item)}
    />
  );
}

export type DashboardProps = {
  userDisplayName: string;
  onLogout?: () => void;
};

/**
 * The suite home in the sidebar pattern of the other apps: Overview, Activity and
 * Today, "Filter activity" with counts, the Project filter at the foot.
 */
/**
 * Quick actions (Join on a meeting, RSVP, Reply and the read check) are switched off in every
 * view for now: a row is just a link that opens its item. The code stays; flip this to bring
 * them back.
 */
const QUICK_ACTIONS = false;

export function Dashboard({ userDisplayName, onLogout }: DashboardProps): ReactElement {
  const now = useMinuteClock();
  const data = useDashboardData(now);
  // The view and the activity filter live in the URL, like the other apps' views and filters.
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const search = useRouterState({ select: (r) => r.location.search as Record<string, unknown> });
  const view = dashboardViewFromPathname(pathname);
  const filter: ActivityFilter | null = validateDashboardRouteSearch(search).filter ?? null;
  const setView = (next: DashboardView) =>
    void navigate({
      to: `/${next}`,
      search: filter ? { filter } : {},
    });
  const setFilter = (
    next: ActivityFilter | null | ((c: ActivityFilter | null) => ActivityFilter | null),
  ) => {
    const value = typeof next === "function" ? next(filter) : next;
    void navigate({ to: `/${view}`, search: value ? { filter: value } : {}, replace: true });
  };
  const [sidebarOpen, setSidebarOpen] = useState(true);
  useDocumentTitle(view === "overview" ? "Home" : `${VIEW_LABELS[view]} · Home`);

  const session = useMemo(() => ({ user: { displayName: userDisplayName } }), [userDisplayName]);
  const viewItems: MenuItemProps[] = [
    {
      label: VIEW_LABELS.today,
      icon: <Sun className="size-4" aria-hidden />,
      selected: view === "today",
      onClick: () => setView("today"),
    },
    {
      label: VIEW_LABELS.overview,
      icon: <LayoutGrid className="size-4" aria-hidden />,
      selected: view === "overview",
      onClick: () => setView("overview"),
    },
    {
      label: VIEW_LABELS.activity,
      icon: <Activity className="size-4" aria-hidden />,
      badge: data.unreadActivity > 0 ? data.unreadActivity : undefined,
      selected: view === "activity",
      onClick: () => setView("activity"),
    },
  ];
  const date = now.toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  // Activity lists what is unread, newest first; a row marked read leaves the list.
  const unreadActivityItems = data.activity.filter((item) => item.readAt == null);
  const activity = filter
    ? unreadActivityItems.filter((item) => matchesActivityFilter(item, filter))
    : unreadActivityItems;
  // A filter keeps the rows of its kind; blocks with no kind (calendar, files, chats) are not filterable and hide.
  const keep = (rows: readonly DashboardRow[]) =>
    filter ? rows.filter((row) => row.kind === filter) : rows;
  const title = VIEW_LABELS[view];
  const o = data.overview;
  const t = data.today;

  return (
    <WorkspaceAppLayout
      className="dashboard"
      sidebar={
        <AppSidebar
          open={sidebarOpen}
          onCloseMobile={() => setSidebarOpen(false)}
          appSwitchSubtitle="Home"
          footer={<WorkspaceSidebarAccountFooter session={session} onLogout={onLogout} />}
        >
          <SidebarSection items={viewItems} />
        </AppSidebar>
      }
      mainHeader={
        <ViewHeader
          title={title}
          actions={
            <FileTypeFilter
              label="Filter activity"
              heading="Activity"
              allOption={{
                label: "All activity",
                checked: filter === null,
                onSelect: () => setFilter(null),
              }}
              options={ACTIVITY_FILTERS.map((id) => ({
                id,
                label: ACTIVITY_FILTER_LABELS[id],
                checked: filter === id,
                onSelect: () => setFilter((current) => (current === id ? null : id)),
              }))}
              filtered={filter !== null}
            />
          }
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
        />
      }
      main={
        <div className="dashboard__column">
          {view === "overview" ? (
            <>
              <header className="dashboard__header">
                <h1 className="dashboard__greeting">{dashboardGreeting(now, userDisplayName)}</h1>
                <p className="dashboard__date">{date}</p>
              </header>
              <DashboardSection title="Now & next" rows={keep(o.nowAndNext)} />
              <DashboardSection title="Needs you" rows={keep(o.needsYou)} />
              <DashboardSection title="Pick up where you left off" rows={keep(o.recent)} />
              <DashboardSection title="Chats" rows={keep(o.chats)} />
              {!data.loading &&
              ![o.nowAndNext, o.needsYou, o.recent, o.chats].some((rows) => keep(rows).length) ? (
                <p className="dashboard__empty">Nothing needs you right now.</p>
              ) : null}
            </>
          ) : view === "today" ? (
            <>
              <header className="dashboard__header">
                <h1 className="dashboard__greeting">Today</h1>
                <p className="dashboard__date">{date}</p>
              </header>
              <DashboardSection title="Agenda" rows={keep(t.agenda)} />
              <DashboardSection title="Tasks due" rows={keep(t.tasks)} />
              <DashboardSection title="New today" rows={keep(t.newToday)} />
              {!data.loading &&
              ![t.agenda, t.tasks, t.newToday].some((rows) => keep(rows).length) ? (
                <p className="dashboard__empty">Nothing planned for today.</p>
              ) : null}
            </>
          ) : (
            <>
              <header className="dashboard__header">
                <h1 className="dashboard__greeting">
                  {filter ? `${title} · ${ACTIVITY_FILTER_LABELS[filter]}` : title}
                </h1>
                <p className="dashboard__date">
                  {activity.length > 0 ? `${activity.length} unread` : "All caught up"}
                </p>
              </header>
              {activity.length > 0 ? (
                <ul className="dashboard__activity notification-inbox-tray__list">
                  {groupChatNotifications(activity).map((group) => (
                    <NotificationInboxRow
                      key={group.item.id}
                      item={group.item}
                      moreCount={group.more}
                      onOpenItem={() => data.openGroup(group)}
                      onMarkRead={() => data.markGroupRead(group)}
                      showUnreadDot={false}
                      actions={
                        QUICK_ACTIONS ? (
                          <ActivityQuick
                            item={group.item}
                            quickFor={data.quickFor}
                            markRead={data.markRead}
                            openItem={data.openItem}
                          />
                        ) : undefined
                      }
                    />
                  ))}
                </ul>
              ) : (
                <p className="dashboard__empty">You're all caught up.</p>
              )}
            </>
          )}
        </div>
      }
    />
  );
}
