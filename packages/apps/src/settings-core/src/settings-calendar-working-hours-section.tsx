import { useEffect, useId, useMemo, useState } from "react";
import { useWatch, type Control } from "react-hook-form";
import { Clock } from "lucide-react";
import {
  calendarDisplayTimeZoneOptions,
  calendarWeekdayLabel,
  readCalendarDisplayPrefs,
  resolveCalendarWeekStart,
} from "@/lib/calendar-display-prefs";
import type { CalendarWorkingHoursOperations } from "@/lib/api/wgw/calendar-working-hours";
import { resolveLocale } from "@/lib/calendar-elements/utils/Locale";
import { subscribeSettingsSliceSaved } from "@/lib/settings-slice-saved";
import {
  withWorkingTime,
  workingTimeFieldValue,
  type CalendarWorkingHoursFormValues,
} from "@/settings-core/src/settings-calendar-working-hours-form";
import { calendarWorkingHoursLabels as labels } from "@/settings-core/src/settings-calendar-working-hours-labels";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import { SettingsServerSectionBody } from "@/settings-core/src/settings-server-section";
import {
  useSettingsCalendarWorkingHours,
  type SettingsCalendarWorkingHoursController,
} from "@/settings-core/src/use-settings-calendar-working-hours";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { CommitTimeInput } from "@/ui/commit-time-input";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Form, FormField } from "@/ui/form";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";
import "./settings-calendar-working-hours-section.css";

/**
 * Working hours in Settings → Calendar (#2933): a switch, the timezone the hours are in, and per
 * weekday whether you work and from when to when. Server-side, so teammates' free/busy can read
 * it; kept while off and independent of "Share my availability". Changes save themselves.
 */
export function SettingsCalendarWorkingHoursSection({
  operations,
}: {
  /** Stories and tests; the app uses the live REST resource (mock without an API). */
  operations?: CalendarWorkingHoursOperations;
}) {
  const controller = useSettingsCalendarWorkingHours(operations);
  return (
    <SettingsPaneCard title={labels.title} icon={<Clock aria-hidden />}>
      <SettingsServerSectionBody
        phase={controller.phase}
        ready={controller.settings !== null}
        retry={controller.retry}
        labels={labels}
      >
        <WorkingHoursForm controller={controller} />
      </SettingsServerSectionBody>
    </SettingsPaneCard>
  );
}

function WorkingHoursForm({ controller }: { controller: SettingsCalendarWorkingHoursController }) {
  const { form } = controller;
  const switchId = useId();
  const enabled = useWatch({ control: form.control, name: "enabled" });
  return (
    <Form {...form}>
      <FormField
        control={form.control}
        name="enabled"
        render={({ field }) => (
          <FieldLabelRow
            layout="inline"
            label={labels.switch}
            description={labels.hint}
            htmlFor={switchId}
          >
            <Switch id={switchId} checked={field.value} onCheckedChange={field.onChange} />
          </FieldLabelRow>
        )}
      />
      {enabled ? <WorkingHoursDetails control={form.control} /> : null}
    </Form>
  );
}

function displayWeekStart(locale: string): number {
  return resolveCalendarWeekStart(readCalendarDisplayPrefs(), locale);
}

function useDisplayWeekStart(locale: string): number {
  const [weekStart, setWeekStart] = useState(() => displayWeekStart(locale));
  useEffect(
    () =>
      subscribeSettingsSliceSaved((event) => {
        if (event.sliceId === "calendar-display") setWeekStart(displayWeekStart(locale));
      }),
    [locale],
  );
  return weekStart;
}

function WorkingHoursDetails({ control }: { control: Control<CalendarWorkingHoursFormValues> }) {
  const locale = resolveLocale(undefined);
  const timeZone = useWatch({ control, name: "timeZone" });
  const timeZoneOptions = useMemo(
    () => calendarDisplayTimeZoneOptions(locale, timeZone),
    [locale, timeZone],
  );
  // Rows follow "Week starts on" (also when it changes on this page); values stay in ISO order.
  const weekStart = useDisplayWeekStart(locale);
  const order = useMemo(
    () => Array.from({ length: 7 }, (_, offset) => ((weekStart - 1 + offset) % 7) + 1),
    [weekStart],
  );
  return (
    <>
      <FormField
        control={control}
        name="timeZone"
        render={({ field }) => (
          <FieldLabelRow layout="inline" label={labels.timeZone} description={labels.timeZoneHint}>
            <Select value={field.value} onValueChange={field.onChange}>
              <CollectionGhostSelectTrigger
                aria-label={labels.timeZoneName}
                label={<SelectValue />}
              />
              <SelectContent align="end" className="max-h-72">
                {timeZoneOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FieldLabelRow>
        )}
      />
      {order.map((day) => (
        <WorkingDayRow key={day} day={day} locale={locale} control={control} />
      ))}
    </>
  );
}

function WorkingDayRow({
  day,
  locale,
  control,
}: {
  day: number;
  locale: string;
  control: Control<CalendarWorkingHoursFormValues>;
}) {
  const switchId = useId();
  const name = calendarWeekdayLabel(day, locale);
  return (
    <FormField
      control={control}
      name={`days.${day - 1}`}
      render={({ field }) => (
        <FieldLabelRow
          layout="inline"
          label={name}
          htmlFor={switchId}
          labelClassName={field.value.on ? undefined : "settings-working-hours__day-label--off"}
        >
          <div className="settings-working-hours__day">
            {field.value.on ? (
              <span className="settings-working-hours__times">
                <CommitTimeInput
                  className="settings-working-hours__time"
                  aria-label={labels.start(name)}
                  step={900}
                  value={field.value.start}
                  onCommit={(next) => field.onChange(withWorkingTime(field.value, "start", next))}
                />
                <span className="settings-working-hours__until">{labels.until}</span>
                <CommitTimeInput
                  className="settings-working-hours__time"
                  aria-label={labels.end(name)}
                  step={900}
                  value={workingTimeFieldValue(field.value.end)}
                  onCommit={(next) => field.onChange(withWorkingTime(field.value, "end", next))}
                />
              </span>
            ) : (
              <span className="settings-working-hours__off">{labels.dayOff}</span>
            )}
            <Switch
              id={switchId}
              aria-label={labels.dayToggle(name)}
              checked={field.value.on}
              onCheckedChange={(on) => field.onChange({ ...field.value, on })}
            />
          </div>
        </FieldLabelRow>
      )}
    />
  );
}
