import { Temporal } from "@/lib/datetime/temporal";
import { html, nothing, unsafeCSS } from "lit";
import { customElement } from "lit/decorators.js";
import { BaseElement } from "../BaseElement/BaseElement.js";
import { getLocaleDirection } from "../utils/Locale.js";
import { formatShortTime, getHourlyTimeLabels } from "../utils/TimeFormatting.js";
import componentStyle from "./CalendarTimeSidebar.css?inline";

@customElement("calendar-time-sidebar")
export class CalendarTimeSidebar extends BaseElement {
  lang = "";
  /** Raw property value; `get hours()` clamps to 1–24. */
  #hoursRaw = 24;
  /** Raw property value; `get startHour()` clamps to 0–23. */
  #startHourRaw = 0;
  /** Live clock label for the now-indicator badge (e.g. `19:37`); omit when out of range. */
  nowTimeLabel?: string;

  static get properties() {
    return {
      lang: { type: String },
      hours: { type: Number },
      startHour: { type: Number, attribute: "start-hour" },
      nowTimeLabel: { type: String, attribute: "now-time-label" },
    } as const;
  }

  static get styles() {
    return [...BaseElement.styles, unsafeCSS(componentStyle)];
  }

  get hours(): number {
    const parsed = Number(this.#hoursRaw);
    return !Number.isFinite(parsed) ? 24 : Math.max(1, Math.min(24, Math.floor(parsed)));
  }

  set hours(value: number | string | null | undefined) {
    const n = Number(value);
    const next = Number.isFinite(n) ? n : NaN;
    if (Object.is(next, this.#hoursRaw)) return;
    const previous = this.#hoursRaw;
    this.#hoursRaw = next;
    this.requestUpdate("hours", previous);
  }

  /** First labelled hour (default 0); with `hours < 24` this shows a sub-range like 08:00–20:00. */
  get startHour(): number {
    const parsed = Number(this.#startHourRaw);
    return !Number.isFinite(parsed) ? 0 : Math.max(0, Math.min(23, Math.floor(parsed)));
  }

  set startHour(value: number | string | null | undefined) {
    const n = Number(value);
    const next = Number.isFinite(n) ? n : NaN;
    if (Object.is(next, this.#startHourRaw)) return;
    const previous = this.#startHourRaw;
    this.#startHourRaw = next;
    this.requestUpdate("startHour", previous);
  }

  render() {
    const direction = getLocaleDirection(this.lang);
    const hours = this.hours;
    const startHour = this.startHour;
    const hourlyLabels = getHourlyTimeLabels(this.lang, hours, startHour);
    const endLabel = getHourlyTimeLabels(this.lang, 1, startHour + hours)[0] ?? "00:00";
    const labels = [...hourlyLabels, endLabel];
    const hourSlots = Math.max(1, hours);
    const nowLabel = this.nowTimeLabel?.trim();
    // The widest time the now badge can show ("12:00 PM", "23:00"): the gutter fits it, so the
    // badge is never cut off when the hour labels are shorter ("1 PM").
    const badgeSizer = formatShortTime(this.lang, Temporal.PlainTime.from({ hour: 12, minute: 0 }));

    return html`
      <div class="time-sidebar" dir=${direction}>
        <div class="weekday-header-slot" aria-hidden="true"></div>
        <div class="all-day-slot" aria-hidden="true"></div>
        <div class="timed-slot">
          <div class="hour-labels" style=${`--_lc-time-sidebar-hours: ${hourSlots};`}>
            <div class="now-badge-sizer" aria-hidden="true">${badgeSizer}</div>
            ${labels.map(
              (label) => html`
                <div class="hour-label-row">
                  <span class="hour-label">${label}</span>
                </div>
              `,
            )}
          </div>
          ${nowLabel ? html`<div class="now-badge" aria-hidden="true">${nowLabel}</div>` : nothing}
        </div>
      </div>
    `;
  }
}
