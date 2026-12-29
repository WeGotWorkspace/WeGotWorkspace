import { memo, useCallback, useMemo, type MouseEvent, type ReactNode } from "react";
import { CalendarDays, Repeat, Video } from "lucide-react";
import { ListItem } from "@/list-item/src/list-item";
import { ListStickyHeader } from "@/list-sticky-header/src/list-sticky-header";
import { CollectionState } from "@/collection-state/src/collection-state";
import { CollectionColorDot } from "@/ui/collection-color-dot";
import { WorkspaceList } from "@/workspace-list/src/workspace-list";
import { workspaceListRowPropsEqual } from "@/workspace-list/src/workspace-list-row-props";
import { useIsTouch } from "@/hooks/use-is-touch";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import {
  formatAgendaDayLabel,
  formatAgendaItemTimes,
  formatAgendaLongDate,
  formatAgendaWeekday,
  groupAgendaDays,
  type AgendaDay,
  type AgendaItem,
  type AgendaRange,
} from "@/lib/calendar-elements/utils/agenda-days";
import type { CalendarEventsMap } from "@/lib/calendar-engine";
import { visibleEventsInRange } from "@/lib/calendar-elements/CalendarViewBase/renderedEvents";
import { filterVisibleCalendarEventsKeepingOverlay } from "@/lib/calendar/calendar-render-overlay";
import { isCalendarEventRecurring } from "@/lib/calendar-elements/types/calendarEventSemantics";
import "./calendar-event-list.css";

const MIDNIGHT = { hour: 0, minute: 0, second: 0 } as const;

/** List mode's days: the shown calendars' occurrences in the range, by day. */
export function calendarPeriodDays(
  events: CalendarEventsMap | undefined,
  visibleCalendarIds: Iterable<string>,
  range: AgendaRange,
  timezone: string,
): AgendaDay[] {
  const visible = filterVisibleCalendarEventsKeepingOverlay(events ?? new Map(), [
    ...visibleCalendarIds,
  ]);
  const expanded = visibleEventsInRange(
    visible,
    { start: range.start.toPlainDateTime(MIDNIGHT), end: range.end.toPlainDateTime(MIDNIGHT) },
    timezone,
  );
  return groupAgendaDays(expanded.entries(), { timezone, range });
}

export type CalendarEventListProps = {
  days: readonly AgendaDay[];
  calendars: readonly CalendarInfo[];
  locale: string;
  /** The occurrence open in the detail pane. */
  activeKey?: string;
  /** Multi-select (as in Tasks, Notes, Contacts): the picked occurrences. */
  selectedIds?: readonly string[];
  selectionMode?: boolean;
  /** A click (plain, Cmd/Ctrl or Shift) on a row. */
  onItemClick: (key: string, event: MouseEvent) => void;
  /** A long press on touch: starts multi-select with that row. */
  onItemLongPress?: (key: string) => void;
  emptyLabel: string;
  untitledLabel: string;
  /** Search results span years: put the year in the day headings. */
  showYearInHeadings?: boolean;
  /** Under the rows, inside the scroller (e.g. the search results' load-more sentinel). */
  footer?: ReactNode;
  /** Occurrences to keep mounted out of view (search scrolls to its first upcoming match). */
  pinnedKeys?: readonly string[];
};

/** The list's multi-select wiring, handed on as one (period list and search results). */
export type CalendarEventListSelection = Pick<
  CalendarEventListProps,
  "selectedIds" | "selectionMode" | "onItemClick" | "onItemLongPress"
>;

const CalendarEventListDayHeading = memo(function CalendarEventListDayHeading({
  id,
  date,
  locale,
  showYear,
}: {
  id: string;
  date: AgendaDay["date"];
  locale: string;
  showYear: boolean;
}) {
  return (
    <ListStickyHeader
      id={id}
      variant="frost"
      emphasis={formatAgendaWeekday(locale, date)}
      rest={formatAgendaDayLabel(locale, date, showYear)}
      label={formatAgendaLongDate(locale, date)}
    />
  );
});

type CalendarEventListRowProps = {
  dateKey: string;
  item: AgendaItem;
  calendar: CalendarInfo | undefined;
  locale: string;
  untitledLabel: string;
  isTouch: boolean;
  /** The row Tab reaches (roving focus): ↑/↓ then move focus within the list. */
  tabStop: boolean;
};

const RECURRING_ICONS = [<Repeat key="repeat" className="size-3.5" aria-hidden />];
const VIDEO_ICON = (
  <span key="video" className="inline-flex">
    <Video className="size-3.5" aria-hidden />
    <span className="sr-only">With video call.</span>
  </span>
);
const NO_ICONS: ReactNode[] = [];
const VIDEO_ICONS = [VIDEO_ICON];
const RECURRING_VIDEO_ICONS = [RECURRING_ICONS[0], VIDEO_ICON];

/** A repeat icon for a series, a video icon when the event has a meeting URL. */
function rowIcons(recurring: boolean, hasMeeting: boolean): ReactNode[] {
  if (recurring) return hasMeeting ? RECURRING_VIDEO_ICONS : RECURRING_ICONS;
  return hasMeeting ? VIDEO_ICONS : NO_ICONS;
}

/**
 * One occurrence on its day. Memoized with the shared list rule (`workspaceListRowPropsEqual`):
 * only the row's own props count, as `SwipeableList` clones each child with fresh props
 * on touch (#1714). Active and selected come from the list's selection context, so a
 * click or a keystroke in the detail pane leaves the other rows alone.
 */
const CalendarEventListRow = memo(function CalendarEventListRow({
  dateKey,
  item,
  calendar,
  locale,
  untitledLabel,
  isTouch,
  tabStop,
}: CalendarEventListRowProps) {
  const { event } = item;
  const times = formatAgendaItemTimes(locale, item);
  // A Tasks due date or a birthday names its source as a calendar would.
  const source =
    calendar ??
    (event.overlayLabel ? { name: event.overlayLabel, color: event.data.color } : undefined);
  return (
    <ListItem
      id={`${dateKey}:${item.id}`}
      itemId={item.id}
      title={event.data.summary.trim()}
      emptyTitle={untitledLabel}
      date={times.start}
      dateBelow={times.end}
      metaPosition="below"
      text={event.data.location?.trim() || null}
      subtitle={
        source ? (
          <span className="calendar-event-list__calendar">
            <CollectionColorDot color={source.color} />
            <span className="calendar-event-list__calendar-name">{source.name}</span>
          </span>
        ) : null
      }
      icons={rowIcons(isCalendarEventRecurring(event), event.data.hasMeeting === true)}
      isActive={false}
      isSelected={false}
      selectionMode={false}
      isTouch={isTouch}
      isDragging={false}
      tabStop={tabStop}
    />
  );
}, workspaceListRowPropsEqual);

/** A row of the windowed list: a day heading, or one occurrence on that day. */
type CalendarEventListEntry =
  | { kind: "day"; key: string; date: AgendaDay["date"]; headingId: string }
  | { kind: "item"; key: string; dateKey: string; item: AgendaItem };

/**
 * The days as one list: each heading, then its occurrences. A multi-day event shows
 * on every day it spans; its first row carries the occurrence key (the row's
 * `data-list-item-id`, which the active and focused rows are pinned by), the others
 * add their day so every list key stays unique.
 */
export function calendarEventListEntries(days: readonly AgendaDay[]): CalendarEventListEntry[] {
  const entries: CalendarEventListEntry[] = [];
  const seen = new Set<string>();
  for (const { date, items } of days) {
    const dateKey = date.toString();
    entries.push({
      kind: "day",
      key: `calendar-day:${dateKey}`,
      date,
      headingId: `calendar-event-list-day-${dateKey}`,
    });
    for (const item of items) {
      const key = seen.has(item.id) ? `${item.id}@${dateKey}` : item.id;
      seen.add(item.id);
      entries.push({ kind: "item", key, dateKey, item });
    }
  }
  return entries;
}

/**
 * The one row Tab reaches (roving focus, as in Drive): the open event, else the first
 * picked one, else the first row. It is pinned, so it is mounted wherever the list is
 * scrolled.
 */
export function calendarEventListFocusKey(
  entries: readonly CalendarEventListEntry[],
  activeKey: string,
  selectedIds: readonly string[],
): string | undefined {
  const rowKeys = new Set(entries.filter((entry) => entry.kind === "item").map(entryKey));
  if (rowKeys.has(activeKey)) return activeKey;
  return selectedIds.find((key) => rowKeys.has(key)) ?? entries.find(isItemEntry)?.key;
}

/** Before a row is measured: the sticky heading, and a row with its gap (desktop, 16px root). */
const DAY_HEADING_ESTIMATE_PX = 36;
const ROW_ESTIMATE_PX = 78;

function entryKey(entry: CalendarEventListEntry): string {
  return entry.key;
}
function isDayEntry(entry: CalendarEventListEntry): boolean {
  return entry.kind === "day";
}
function isItemEntry(entry: CalendarEventListEntry): boolean {
  return entry.kind === "item";
}
const estimateEntry = (entry: CalendarEventListEntry) =>
  entry.kind === "day" ? DAY_HEADING_ESTIMATE_PX : ROW_ESTIMATE_PX;

/** A day: its sticky heading sticks for exactly its own rows. */
function renderDaySection(heading: CalendarEventListEntry, content: ReactNode[]) {
  const labelledBy = heading.kind === "day" ? heading.headingId : undefined;
  return <section aria-labelledby={labelledBy}>{content}</section>;
}

/**
 * Calendar list mode: the suite list (sticky day headings + `ListItem` rows, as in
 * Contacts and Tasks). Each row: title with its start top right and its end under it, the location as the
 * preview, the calendar on the meta line. Above 80 rows only the rows near the
 * scrollport mount (`WorkspaceList`).
 */
export function CalendarEventList({
  days,
  calendars,
  locale,
  activeKey = "",
  selectedIds = [],
  selectionMode = false,
  onItemClick,
  onItemLongPress,
  emptyLabel,
  untitledLabel,
  showYearInHeadings = false,
  footer,
  pinnedKeys,
}: CalendarEventListProps) {
  const isTouch = useIsTouch();
  const calendarsById = useMemo(
    () => new Map(calendars.map((calendar) => [calendar.id, calendar])),
    [calendars],
  );
  const entries = useMemo(() => calendarEventListEntries(days), [days]);
  const focusKey = useMemo(
    () => calendarEventListFocusKey(entries, activeKey, selectedIds),
    [activeKey, entries, selectedIds],
  );
  // Every day-row of the focused occurrence stays mounted: they share one
  // `data-list-item-id`, so the focus pin cannot tell a continuation row from the first.
  const pinned = useMemo(() => {
    const focusEntry = entries.find((entry) => entry.kind === "item" && entry.key === focusKey);
    if (focusEntry?.kind !== "item") return pinnedKeys;
    const dayRows = entries.flatMap((entry) =>
      entry.kind === "item" && entry.item.id === focusEntry.item.id ? [entry.key] : [],
    );
    return [...dayRows, ...(pinnedKeys ?? [])];
  }, [entries, focusKey, pinnedKeys]);
  const renderEntry = useCallback(
    (entry: CalendarEventListEntry) =>
      entry.kind === "day" ? (
        <CalendarEventListDayHeading
          id={entry.headingId}
          date={entry.date}
          locale={locale}
          showYear={showYearInHeadings}
        />
      ) : (
        <CalendarEventListRow
          dateKey={entry.dateKey}
          item={entry.item}
          calendar={calendarsById.get(entry.item.event.calendarId ?? "")}
          locale={locale}
          untitledLabel={untitledLabel}
          isTouch={isTouch}
          tabStop={entry.key === focusKey}
        />
      ),
    [calendarsById, focusKey, isTouch, locale, showYearInHeadings, untitledLabel],
  );

  if (days.length === 0) {
    return (
      <div className="calendar-event-list calendar-event-list--empty collection-state-host">
        <CollectionState icon={<CalendarDays className="size-12" />}>{emptyLabel}</CollectionState>
      </div>
    );
  }

  const multiSelect = selectionMode || selectedIds.length > 1;
  return (
    <div className="calendar-event-list">
      <WorkspaceList
        items={entries}
        getKey={entryKey}
        renderItem={renderEntry}
        estimateSize={estimateEntry}
        isHeader={isDayEntry}
        renderSection={renderDaySection}
        pinnedKeys={pinned}
        isTouch={isTouch}
        // As in Tasks: only the single open event paints as active.
        activeId={multiSelect ? "" : activeKey}
        selectedIds={selectedIds}
        selectionMode={multiSelect}
        onItemClick={onItemClick}
        onItemLongPress={onItemLongPress}
      />
      {footer}
    </div>
  );
}
