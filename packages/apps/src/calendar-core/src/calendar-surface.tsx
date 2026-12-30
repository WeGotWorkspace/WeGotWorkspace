import { createElement, useEffect, useRef } from "react";
import type { Temporal } from "@/lib/datetime/temporal";
import type { CalendarEventsMap } from "@/lib/calendar-engine";
import type { WgwCalendarSurface } from "@/lib/calendar-elements/wgw/wgw-calendar-surface";
import "@/lib/calendar-elements/wgw/wgw-calendar-surface";
import type { EventsAPIContextValue } from "@/lib/calendar-elements/context/EventsAPIContext";
import type { CalendarBackdrop } from "@/lib/calendar-elements/types/TimeLine";
import { resolveCreateIntentAllDay } from "@/calendar-core/src/calendar-editor-model";
import type { CalendarPresentation, CalendarViewId } from "@/lib/models/calendar-types";
import {
  bindCalendarEventSelected,
  measureCalendarCreatePreviewOrigin,
  selectionOriginFromEvent,
  type CalendarEventSelectionOrigin,
  type CalendarEventTimesDraft,
} from "@/calendar-core/src/calendar-event-preview";
import type { RecurrenceScopeChoice } from "@/calendar-core/src/calendar-recurrence-scope";
import type { RecurrenceScopeRequest } from "@/calendar-core/src/calendar-recurrence-scope";

const EMPTY_EVENTS: CalendarEventsMap = new Map();
const NO_BACKDROPS: CalendarBackdrop[] = [];

/** Lit surface time-range view (list vs grid is `presentation`). */
export type CalendarSurfaceViewId = CalendarViewId;

/** Drag/click create intent from cancelable `event-create-requested`. */
export type CalendarSurfaceCreateIntent = {
  calendarId?: string;
  allDay: boolean;
  start: Temporal.PlainDateTime;
  /** Exclusive end for all-day; wall-clock end for timed. */
  end: Temporal.PlainDateTime;
  title?: string;
  /** Viewport rect of the create-preview card when the intent was emitted. */
  origin?: CalendarEventSelectionOrigin;
};

export type CalendarSurfaceProps = {
  view: CalendarSurfaceViewId;
  presentation: CalendarPresentation;
  /** ISO date for the view anchor (view-group aligns its own grid start). */
  startDate: string;
  events: CalendarEventsMap;
  /** Render-only Tasks due markers merged after calendar visibility filter. */
  taskDueMarkers?: CalendarEventsMap;
  /** Render-only contact birthdays, merged after the visibility filter. */
  birthdayMarkers?: CalendarEventsMap;
  /** Render-only teammates' busy blocks, merged after the visibility filter. */
  availabilityBlocks?: CalendarEventsMap;
  /** Teammates' off-hours, shaded behind the day/week grid. */
  availabilityOffHours?: CalendarBackdrop[];
  visibleCalendarIds?: string[];
  selectedCalendarId?: string;
  contextValue?: EventsAPIContextValue;
  onEventSelected?: (key: string, origin?: CalendarEventSelectionOrigin) => void | Promise<void>;
  /**
   * Live move/resize draft times from Lit (same source as the grid card preview).
   * `null` clears the draft when the gesture ends or the engine map catches up.
   */
  onEventTimesDraft?: (draft: CalendarEventTimesDraft | null) => void;
  /** User picked a day number in Lit — React owns the dropdown/URL view write. */
  onViewChange?: (view: CalendarSurfaceViewId) => void;
  /** Lit changed the anchor date (day click, week swipe, …). */
  onStartDateChange?: (isoDate: string) => void;
  /**
   * Drag/click create intent. When provided, the cancelable Lit create is
   * prevented so the adapter does not persist until the create UI saves.
   */
  onCreateRequested?: (intent: CalendarSurfaceCreateIntent) => void;
  /**
   * Open create range (popover or dialog), or the in-flight save after create closes.
   * Lit keeps the drag-create card in that slot until a real event replaces it.
   */
  pendingCreateIntent?: CalendarSurfaceCreateIntent | null;
  /**
   * Event currently open in the details popover. Empty when closed so TimeLine
   * keeps coarse resize handles off until a short-press selection.
   */
  selectedEventKey?: string;
  locale?: string;
  timezone?: string;
  weekStart?: number;
  /** Day/week grid zoom: hours that fill the viewport. Unset = default hour height. */
  visibleHours?: number;
  /** First visible hour when `visibleHours` is set and today is out of range. */
  visibleHoursStart?: number;
  /** Ask Only-this / This-and-future (delete also offers All instances). */
  requestRecurrenceScope?: (
    request: RecurrenceScopeRequest,
  ) => Promise<RecurrenceScopeChoice | null>;
  /** Lit chose this-and-future delete — truncate master at the occurrence. */
  onRecurrenceFutureDelete?: (args: {
    masterId: string;
    recurrenceId: string;
    allDay?: boolean;
  }) => void;
  /** Lit chose this-and-future on drag — truncate master and fork at the new times. */
  onRecurrenceFutureUpdate?: (args: {
    masterId: string;
    recurrenceId: string;
    allDay?: boolean;
    start: Temporal.PlainDateTime;
    end: Temporal.PlainDateTime;
    summary?: string;
    location?: string;
    calendarId?: string;
  }) => void;
};

/**
 * React boundary for the vendored lit calendar views: sets properties
 * imperatively on the `wgw-calendar-surface` host and listens for the
 * composed interaction events. All rendering and drag interactions live in
 * the lit layer.
 */
export function CalendarSurface({
  view,
  presentation,
  startDate,
  events,
  taskDueMarkers,
  birthdayMarkers,
  availabilityBlocks,
  availabilityOffHours,
  visibleCalendarIds,
  selectedCalendarId,
  contextValue,
  onEventSelected,
  onEventTimesDraft,
  onViewChange,
  onStartDateChange,
  onCreateRequested,
  pendingCreateIntent,
  selectedEventKey,
  locale,
  timezone,
  weekStart,
  visibleHours,
  visibleHoursStart,
  requestRecurrenceScope,
  onRecurrenceFutureDelete,
  onRecurrenceFutureUpdate,
}: CalendarSurfaceProps) {
  const hostRef = useRef<WgwCalendarSurface | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const startDateRef = useRef(startDate);
  startDateRef.current = startDate;
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const onStartDateChangeRef = useRef(onStartDateChange);
  onStartDateChangeRef.current = onStartDateChange;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.view = view;
    host.presentation = presentation;
    host.startDate = startDate;
    host.events = events;
    host.taskDueMarkers = taskDueMarkers ?? new Map();
    host.birthdayMarkers = birthdayMarkers ?? EMPTY_EVENTS;
    host.availabilityBlocks = availabilityBlocks ?? EMPTY_EVENTS;
    host.availabilityOffHours = availabilityOffHours ?? NO_BACKDROPS;
    host.visibleCalendarIds = visibleCalendarIds;
    host.selectedCalendarId = selectedCalendarId;
    // Keep EventsAPI selection aligned with the React sidebar create-target.
    // createCalendarEventsApi otherwise falls back to isDefault and click-create
    // would ignore the highlighted calendar row.
    host.contextValue = contextValue
      ? {
          ...contextValue,
          getSelectedCalendarId: () => {
            const fromHost = selectedCalendarId?.trim();
            if (fromHost) return fromHost;
            return contextValue.getSelectedCalendarId();
          },
        }
      : undefined;
    host.requestRecurrenceScope = requestRecurrenceScope;
    host.pendingCreateIntent = pendingCreateIntent ?? null;
    host.selectedEventKey = selectedEventKey ?? "";
    host.lang = locale ?? "";
    host.timezone = timezone;
    if (weekStart != null) host.weekStart = weekStart;
    host.visibleHours = visibleHours;
    host.visibleHoursStart = visibleHoursStart;
  }, [
    view,
    presentation,
    startDate,
    events,
    taskDueMarkers,
    birthdayMarkers,
    availabilityBlocks,
    availabilityOffHours,
    visibleCalendarIds,
    selectedCalendarId,
    contextValue,
    requestRecurrenceScope,
    pendingCreateIntent,
    selectedEventKey,
    locale,
    timezone,
    weekStart,
    visibleHours,
    visibleHoursStart,
  ]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onEventSelected) return;
    return bindCalendarEventSelected(host, onEventSelected);
  }, [onEventSelected]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onEventTimesDraft) return;
    const handle = (event: Event) => {
      const detail = (event as CustomEvent<CalendarEventTimesDraft | null>).detail;
      onEventTimesDraft(detail ?? null);
    };
    host.addEventListener("event-times-draft", handle);
    return () => host.removeEventListener("event-times-draft", handle);
  }, [onEventTimesDraft]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    // `view-changed` is a Lit property echo, not user intent. Honoring it after the
    // dropdown writes week let a leftover day remount bounce React/URL forever.
    // Day-number clicks are `day-selection`; swipe is `start-date-changed`.
    const handleStartDateChanged = () => {
      const onStart = onStartDateChangeRef.current;
      if (!onStart) return;
      const next = host.startDate;
      if (typeof next === "string" && next !== "" && next !== startDateRef.current) {
        onStart(next);
      }
    };

    const handleDaySelection = (event: Event) => {
      const date = (event as CustomEvent<{ date?: string }>).detail?.date;
      if (typeof date === "string" && date !== "" && date !== startDateRef.current) {
        onStartDateChangeRef.current?.(date);
      }
      if (viewRef.current !== "day") {
        onViewChangeRef.current?.("day");
      }
    };

    host.addEventListener("start-date-changed", handleStartDateChanged);
    host.addEventListener("day-selection", handleDaySelection);
    return () => {
      host.removeEventListener("start-date-changed", handleStartDateChanged);
      host.removeEventListener("day-selection", handleDaySelection);
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onCreateRequested) return;

    const handleCreateRequested = (event: Event) => {
      // Prefer create UI → save over optimistic adapter create.
      event.preventDefault();
      const detail = (
        event as CustomEvent<{
          envelope?: { calendarId?: string };
          content?: {
            start?: Temporal.PlainDateTime;
            end?: Temporal.PlainDateTime;
            allDay?: boolean;
            summary?: string;
          };
          origin?: CalendarEventSelectionOrigin;
        }>
      ).detail;
      const start = detail?.content?.start;
      const end = detail?.content?.end;
      if (!start || !end) return;
      const origin =
        detail?.origin ??
        selectionOriginFromEvent(event) ??
        measureCalendarCreatePreviewOrigin(host);
      onCreateRequested({
        calendarId: detail.envelope?.calendarId,
        allDay: resolveCreateIntentAllDay({
          start,
          end,
          allDay: detail.content?.allDay,
        }),
        start,
        end,
        title: detail.content?.summary,
        ...(origin ? { origin } : {}),
      });
    };

    host.addEventListener("event-create-requested", handleCreateRequested);
    return () => host.removeEventListener("event-create-requested", handleCreateRequested);
  }, [onCreateRequested]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onRecurrenceFutureDelete) return;
    const handleFutureDelete = (event: Event) => {
      const detail = (
        event as CustomEvent<{ masterId?: string; recurrenceId?: string; allDay?: boolean }>
      ).detail;
      if (!detail?.masterId || !detail.recurrenceId) return;
      onRecurrenceFutureDelete({
        masterId: detail.masterId,
        recurrenceId: detail.recurrenceId,
        allDay: detail.allDay,
      });
    };
    host.addEventListener("recurrence-future-delete", handleFutureDelete);
    return () => host.removeEventListener("recurrence-future-delete", handleFutureDelete);
  }, [onRecurrenceFutureDelete]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onRecurrenceFutureUpdate) return;
    const handleFutureUpdate = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          masterId?: string;
          recurrenceId?: string;
          allDay?: boolean;
          start?: Temporal.PlainDateTime;
          end?: Temporal.PlainDateTime;
          summary?: string;
          location?: string;
          calendarId?: string;
        }>
      ).detail;
      if (!detail?.masterId || !detail.recurrenceId || !detail.start || !detail.end) return;
      onRecurrenceFutureUpdate({
        masterId: detail.masterId,
        recurrenceId: detail.recurrenceId,
        allDay: detail.allDay,
        start: detail.start,
        end: detail.end,
        summary: detail.summary,
        location: detail.location,
        calendarId: detail.calendarId,
      });
    };
    host.addEventListener("recurrence-future-update", handleFutureUpdate);
    return () => host.removeEventListener("recurrence-future-update", handleFutureUpdate);
  }, [onRecurrenceFutureUpdate]);

  return createElement("wgw-calendar-surface", {
    ref: hostRef,
    class: "calendar-surface",
  });
}
