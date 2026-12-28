import { ContextProvider } from "@lit/context";
import { css, html, LitElement } from "lit";
import type { CalendarEventsMap as EventsMap } from "@/lib/calendar-engine";
import type { PendingCreateGeometry } from "../CalendarTimelineView/pendingOccurrenceGeometry.js";
import type { CalendarViewGroup } from "../CalendarViewGroup/CalendarViewGroup.js";
import type { CalendarBackdrop } from "../types/TimeLine.js";
import { eventsAPIContext, type EventsAPIContextValue } from "../context/EventsAPIContext.js";
import "../CalendarViewGroup/CalendarViewGroup.js";
import { filterVisibleCalendarEventsKeepingOverlay } from "@/lib/calendar/calendar-render-overlay";

/**
 * WGW-owned host for the vendored lit-calendar views (this file is ours, not
 * vendored): provides the events-api context (Dexie-first EventsAPI in the app,
 * a mock in stories, or nothing for read-only offline rendering) and renders
 * `<calendar-view-group>` with the visibility filtering the reference
 * `<event-calendar>` shell applies. React drives it through properties; the
 * host mirrors view-group navigation (day-number → day view, etc.) onto its
 * own properties so React can stay the source of truth.
 * Interaction events (`event-selected`, `event-create-requested`, …) bubble out
 * composed.
 */
export class WgwCalendarSurface extends LitElement {
  static styles = css`
    /* Must match styles/host-font.css (Lit css\`\` cannot @import that sheet). */
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      --font-sans: var(--font-we-got-sans);
      --default-font-family: var(--font-we-got-sans);
      font-family: var(--font-sans);
    }
    calendar-view-group {
      flex: 1;
      min-height: 0;
    }
  `;

  static get properties() {
    return {
      view: { type: String },
      presentation: { type: String },
      startDate: { type: String, attribute: "start-date" },
      weekStart: { type: Number, attribute: "week-start" },
      timezone: { type: String },
      visibleHours: { type: Number, attribute: "visible-hours" },
      visibleHoursStart: { type: Number, attribute: "visible-hours-start" },
      lang: { type: String },
      selectedCalendarId: { type: String, attribute: false },
      events: { attribute: false },
      taskDueMarkers: { attribute: false },
      birthdayMarkers: { attribute: false },
      availabilityBlocks: { attribute: false },
      availabilityOffHours: { attribute: false },
      visibleCalendarIds: { attribute: false },
      pendingCreateIntent: { attribute: false },
      selectedEventKey: { type: String, attribute: "selected-event-key" },
    } as const;
  }

  view = "month";
  presentation: "grid" | "list" = "grid";
  startDate = "";
  weekStart = 1;
  timezone?: string;
  visibleHours?: number;
  visibleHoursStart?: number;
  selectedCalendarId?: string;
  events: EventsMap = new Map();
  /** Render-only Tasks due markers; merged after calendar visibility filter. */
  taskDueMarkers: EventsMap = new Map();
  /** Render-only contact birthdays (#2934); merged after the calendar visibility filter too. */
  birthdayMarkers: EventsMap = new Map();
  /** Teammates' read-only busy blocks (`availability:{username}`); merged after the filter too. */
  availabilityBlocks: EventsMap = new Map();
  /** Teammates' off-hours, shaded behind the day/week grid; never events. */
  availabilityOffHours: CalendarBackdrop[] = [];
  visibleCalendarIds?: string[];
  /** Create-dialog range while the React editor is open (drag-create preview persist). */
  pendingCreateIntent: PendingCreateGeometry | null = null;
  /** Event open in the React details popover; empty when nothing is previewed. */
  selectedEventKey = "";
  /**
   * React-provided resolver for Only-this / This-and-future (and All instances
   * on delete) when editing recurring occurrences via drag/delete in the Lit
   * views. Lit views reach this host across shadow roots (not via light-DOM
   * `closest` alone).
   */
  requestRecurrenceScope?: (request: {
    action: "edit" | "delete" | "update";
    masterId: string;
    recurrenceId?: string;
    description?: string;
  }) => Promise<"thisInstance" | "thisAndFuture" | "allInstances" | null>;

  #provider = new ContextProvider(this, { context: eventsAPIContext });

  /** The mutation/store API for the views; undefined renders read-only. */
  set contextValue(value: EventsAPIContextValue | undefined) {
    if (value) {
      this.#provider.setValue(value, true);
    }
  }

  get #visibleEvents(): EventsMap {
    // Two overlay entry points, different owners:
    // 1. `events` may already contain overlay rows (CalendarViewBase preserve
    //    after EventsAPI apply, tests).
    //    The filter must keep those when every calendar is hidden.
    // 2. Live Tasks dues and contact birthdays are injected via `taskDueMarkers` and
    //    `birthdayMarkers` *after* the filter so they never need a calendarId and stay
    //    out of the VEVENT map.
    const filtered = filterVisibleCalendarEventsKeepingOverlay(
      this.events,
      this.visibleCalendarIds,
    );
    const overlays = [this.taskDueMarkers, this.birthdayMarkers, this.availabilityBlocks].filter(
      (overlay) => overlay && overlay.size > 0,
    );
    if (overlays.length === 0) return filtered;
    const next: EventsMap = new Map(filtered);
    for (const overlay of overlays) {
      for (const [key, event] of overlay) next.set(key, event);
    }
    return next;
  }

  /** Keep host props aligned when the view-group navigates on its own (day click, swipe). */
  #syncFromViewGroup = (event: Event) => {
    const target = event.target as CalendarViewGroup | null;
    if (!target) return;
    this.view = target.view;
    this.presentation = target.presentation;
    const nextStart = target.startDate;
    if (nextStart) this.startDate = nextStart.toString();
  };

  override render() {
    return html`
      <calendar-view-group
        .events=${this.#visibleEvents}
        .backdrops=${this.availabilityOffHours}
        view=${this.view}
        presentation=${this.presentation}
        start-date=${this.startDate}
        week-start=${this.weekStart}
        .timezone=${this.timezone}
        .visibleHours=${this.visibleHours}
        .visibleHoursStart=${this.visibleHoursStart}
        lang=${this.lang ?? ""}
        selected-calendar-id=${this.selectedCalendarId ?? ""}
        .pendingCreateIntent=${this.pendingCreateIntent}
        .selectedEventKey=${this.selectedEventKey}
        @view-changed=${this.#syncFromViewGroup}
        @start-date-changed=${this.#syncFromViewGroup}
        @day-selection=${this.#syncFromViewGroup}
        @presentation-changed=${this.#syncFromViewGroup}
      ></calendar-view-group>
    `;
  }
}

if (!customElements.get("wgw-calendar-surface")) {
  customElements.define("wgw-calendar-surface", WgwCalendarSurface);
}

declare global {
  interface HTMLElementTagNameMap {
    "wgw-calendar-surface": WgwCalendarSurface;
  }
}
