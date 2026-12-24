import { Circle, Eye, Globe, Rss } from "lucide-react";
import {
  CollectionSidebarMark,
  CollectionSidebarRow,
} from "@/collection-sidebar/src/collection-sidebar-row";
import {
  canOpenCalendarSettings,
  canWriteCalendarCollection,
  isProjectLockedCalendar,
} from "@/calendar-core/src/calendar-collection-write";
import { isSharedWithMeCalendar } from "@/calendar-core/src/calendar-sidebar-order";
import { isSubscribedCalendar } from "@/calendar-core/src/calendar-subscription";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import { useCalendarSectionCollapsed } from "@/calendar-core/src/use-calendar-section-collapsed";
import { SidebarSection } from "@/sidebar-section/src/sidebar-section";
import { sectionToggleAll } from "@/sidebar-section/src/section-toggle-all";

type CalendarSidebarRowsProps = Parameters<typeof CalendarSidebarRows>[0];

/**
 * My calendars: the user's own and Team calendars, with a show/hide-all dot
 * and a fold remembered on this device.
 */
export function MyCalendarsSidebarSection({
  rowProps,
  onSetVisible,
  labels,
}: {
  rowProps: CalendarSidebarRowsProps;
  onSetVisible: (calendarIds: readonly string[], visible: boolean) => void;
  labels: Pick<
    CalendarUILabels,
    "myCalendarsSection" | "myCalendarsShowAll" | "myCalendarsHideAll"
  >;
}) {
  const { collapsed, toggleCollapsed } = useCalendarSectionCollapsed("myCalendarsCollapsed");
  const ids = rowProps.calendars.map((calendar) => calendar.id);
  return (
    <SidebarSection
      title={labels.myCalendarsSection}
      collapsed={collapsed}
      onToggleCollapsed={toggleCollapsed}
      toggleAll={sectionToggleAll({
        ids,
        isOn: (id) => !rowProps.hiddenCalendarIds.has(id),
        onSetAll: (on) => onSetVisible(ids, on),
        showLabel: labels.myCalendarsShowAll,
        hideLabel: labels.myCalendarsHideAll,
      })}
    >
      <CalendarSidebarRows {...rowProps} />
    </SidebarSection>
  );
}

export type CalendarRowLabels = Pick<
  CalendarUILabels,
  "editCalendar" | "subscribedCalendarBadge" | "publishedCalendarBadge" | "viewOnlyCalendarBadge"
>;

/** My calendars / Shared with me rows: visibility, create target, edit, marks. */
export function CalendarSidebarRows({
  calendars,
  hiddenCalendarIds,
  defaultCalendarId,
  canDeleteCalendars,
  canUnsubscribe,
  labels,
  pendingCalendarIds,
  pendingSyncLabel,
  onToggleVisibility,
  onSelectDefault,
  onEdit,
}: {
  calendars: CalendarInfo[];
  hiddenCalendarIds: ReadonlySet<string>;
  defaultCalendarId?: string;
  canDeleteCalendars: boolean;
  canUnsubscribe: boolean;
  /** The edit button and the subscribed, public-link and view-only marks. */
  labels: CalendarRowLabels;
  pendingCalendarIds?: ReadonlySet<string>;
  pendingSyncLabel: string;
  onToggleVisibility: (calendarId: string) => void;
  onSelectDefault: (calendarId: string) => void;
  onEdit: (calendarId: string) => void;
}) {
  return (
    <>
      {calendars.map((calendar) => {
        const visible = !hiddenCalendarIds.has(calendar.id);
        const subscribed = isSubscribedCalendar(calendar);
        const viewOnly = !canWriteCalendarCollection(calendar);
        const mayEdit = canOpenCalendarSettings(calendar);
        const mayDelete = subscribed
          ? canUnsubscribe
          : (calendar.mayDelete !== false || isSharedWithMeCalendar(calendar)) &&
            canDeleteCalendars;
        const canManage = !isProjectLockedCalendar(calendar) && (mayEdit || mayDelete);
        const selected = calendar.id === defaultCalendarId;
        return (
          <CollectionSidebarRow
            key={calendar.id}
            blockName="calendar-sidebar-row"
            name={calendar.name}
            color={calendar.color}
            selected={selected}
            visible={visible}
            onToggleVisibility={() => onToggleVisibility(calendar.id)}
            onSelect={() => onSelectDefault(calendar.id)}
            onEdit={canManage ? () => onEdit(calendar.id) : undefined}
            editLabel={labels.editCalendar}
            badges={
              <>
                {subscribed ? (
                  <CollectionSidebarMark
                    label={labels.subscribedCalendarBadge}
                    className="calendar-sidebar-row__subscription"
                  >
                    <Rss className="size-3.5" aria-hidden />
                  </CollectionSidebarMark>
                ) : null}
                {calendar.publicFeed ? (
                  <CollectionSidebarMark
                    label={labels.publishedCalendarBadge}
                    className="calendar-sidebar-row__published"
                  >
                    <Globe className="size-3.5" aria-hidden />
                  </CollectionSidebarMark>
                ) : null}
                {viewOnly && !subscribed ? (
                  <CollectionSidebarMark
                    label={labels.viewOnlyCalendarBadge}
                    className="calendar-sidebar-row__readonly"
                  >
                    <Eye className="size-3.5" aria-hidden />
                  </CollectionSidebarMark>
                ) : null}
              </>
            }
            trailing={
              pendingCalendarIds?.has(calendar.id) ? (
                <span
                  className="calendar-sidebar-row__pending-sync"
                  role="img"
                  aria-label={pendingSyncLabel}
                >
                  <Circle className="size-2.5" fill="currentColor" strokeWidth={0} />
                </span>
              ) : null
            }
          />
        );
      })}
    </>
  );
}
