import { useId, useState } from "react";
import { useWatch, type Control } from "react-hook-form";
import { CalendarClock } from "lucide-react";
import { Button, buttonVariants } from "@/button/src/button";
import { LoadingSpinner } from "@/loading-spinner/src/loading-spinner";
import type { CalendarAvailabilitySettingsOperations } from "@/lib/api/wgw/calendar-availability";
import type {
  CalendarAvailabilityDetail,
  CalendarAvailabilityFormValues,
} from "@/settings-core/src/settings-calendar-availability-form";
import { calendarAvailabilityLabels as labels } from "@/settings-core/src/settings-calendar-availability-labels";
import { SettingsPaneCard } from "@/settings-core/src/settings-pane-card";
import {
  useSettingsCalendarAvailability,
  type SettingsCalendarAvailabilityController,
} from "@/settings-core/src/use-settings-calendar-availability";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/ui/alert-dialog";
import { Form, FormField } from "@/ui/form";
import { CollectionColorDot } from "@/ui/collection-color-dot";
import { CollectionGhostSelectTrigger } from "@/ui/collection-ghost-select";
import { FieldLabelRow } from "@/ui/field-label-row";
import { Select, SelectContent, SelectItem, SelectValue } from "@/ui/select";
import { Switch } from "@/ui/switch";
import type { CalendarAvailabilityCalendar } from "@wgw/openapi-types/calendars-types";
import "./settings-calendar-availability-section.css";

/** Calendar color when the server has none (same fallback as the JMAP calendar mapping). */
const FALLBACK_CALENDAR_COLOR = "#4285f4";

/**
 * Availability in Settings → Calendar (#1912): whether people in the owner's Teams see when
 * they are busy, and per calendar one choice: "Do not add", time only, or (personal calendars
 * only) title and location. Server-side; changes save themselves. The choices show only while
 * sharing is on. The public link (#2404) needs sharing too and lives in the Calendar sidebar, on
 * the pencil of the user's own Team availability row; turning sharing off turns it off.
 */
export function SettingsCalendarAvailabilitySection({
  operations,
}: {
  /** Stories and tests; the app uses the live REST resource (mock without an API). */
  operations?: CalendarAvailabilitySettingsOperations;
}) {
  const controller = useSettingsCalendarAvailability(operations);
  return (
    <SettingsPaneCard title={labels.title} icon={<CalendarClock aria-hidden />}>
      <AvailabilityBody controller={controller} />
    </SettingsPaneCard>
  );
}

function AvailabilityBody({ controller }: { controller: SettingsCalendarAvailabilityController }) {
  const { phase, settings, retry } = controller;
  if (phase === "loading") {
    // The switch row as it will be, with a spinner where the switch goes: nothing shifts.
    return (
      <FieldLabelRow layout="inline" label={labels.switch} description={labels.offHint}>
        <span className="settings-availability__pending" role="status" aria-label={labels.loading}>
          <LoadingSpinner size="sm" />
        </span>
      </FieldLabelRow>
    );
  }
  if (phase === "offline") {
    return (
      <p className="settings-availability__status" role="status">
        {labels.offline}
      </p>
    );
  }
  if (phase === "error" || !settings) {
    return (
      <div className="settings-availability__error" role="alert">
        <p className="settings-availability__status">{labels.loadError}</p>
        <Button type="button" variant="outline" size="sm" label={labels.retry} onClick={retry} />
      </div>
    );
  }
  return <AvailabilityForm controller={controller} />;
}

function AvailabilityForm({ controller }: { controller: SettingsCalendarAvailabilityController }) {
  const { form, settings } = controller;
  const switchId = useId();
  const enabled = useWatch({ control: form.control, name: "enabled" });
  // Turning sharing off hides you from your Teams at once: ask first, like the public link does.
  const [confirmStop, setConfirmStop] = useState(false);
  return (
    <Form {...form}>
      <div className="settings-availability">
        <FormField
          control={form.control}
          name="enabled"
          render={({ field }) => (
            <FieldLabelRow
              layout="inline"
              label={labels.switch}
              description={labels.offHint}
              htmlFor={switchId}
            >
              <Switch
                id={switchId}
                checked={field.value}
                onCheckedChange={(next) => {
                  if (!next && field.value) setConfirmStop(true);
                  else field.onChange(next);
                }}
              />
            </FieldLabelRow>
          )}
        />
        {enabled ? (
          <AvailabilityCalendars calendars={settings?.calendars ?? []} control={form.control} />
        ) : null}
      </div>
      <AlertDialog open={confirmStop} onOpenChange={setConfirmStop}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{labels.stopSharingTitle}</AlertDialogTitle>
            <AlertDialogDescription>{labels.stopSharingDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{labels.cancel}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: "destructive" })}
              onClick={() => form.setValue("enabled", false, { shouldDirty: true })}
            >
              {labels.stopSharingConfirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Form>
  );
}

function AvailabilityCalendars({
  calendars,
  control,
}: {
  calendars: CalendarAvailabilityCalendar[];
  control: Control<CalendarAvailabilityFormValues>;
}) {
  const headingId = useId();
  return (
    <section className="settings-availability__group" aria-labelledby={headingId}>
      <h3 id={headingId} className="settings-availability__heading">
        {labels.calendarsHeading}
      </h3>
      <p className="settings-availability__hint">{labels.calendarsHint}</p>
      <p className="settings-availability__hint">{labels.publicLinkWhere}</p>
      {calendars.length > 0 ? (
        calendars.map((calendar, index) => (
          <AvailabilityCalendarRow
            key={calendar.calendarId}
            calendar={calendar}
            index={index}
            control={control}
          />
        ))
      ) : (
        <p className="settings-availability__hint">{labels.calendarsNone}</p>
      )}
    </section>
  );
}

/** One dropdown value per row: "Do not add", or the detail level of an included calendar. */
const EXCLUDE = "exclude";

function AvailabilityCalendarRow({
  calendar,
  index,
  control,
}: {
  calendar: CalendarAvailabilityCalendar;
  index: number;
  control: Control<CalendarAvailabilityFormValues>;
}) {
  const triggerId = useId();
  const isTeam = calendar.source === "team";
  return (
    <FormField
      control={control}
      name={`calendars.${index}`}
      render={({ field }) => (
        <FieldLabelRow
          layout="inline"
          label={calendar.name}
          description={isTeam ? labels.teamHint : undefined}
          htmlFor={triggerId}
          labelClassName={field.value.include ? undefined : "settings-availability__excluded"}
          icon={<CollectionColorDot color={calendar.color ?? FALLBACK_CALENDAR_COLOR} />}
        >
          <Select
            value={field.value.include ? field.value.detail : EXCLUDE}
            onValueChange={(value) =>
              field.onChange(
                value === EXCLUDE
                  ? { ...field.value, include: false }
                  : {
                      ...field.value,
                      include: true,
                      detail: value as CalendarAvailabilityDetail,
                    },
              )
            }
          >
            <CollectionGhostSelectTrigger id={triggerId} label={<SelectValue />} />
            <SelectContent align="end">
              <SelectItem value={EXCLUDE}>{labels.exclude}</SelectItem>
              <SelectItem value="busy">{labels.detailBusy}</SelectItem>
              {isTeam ? null : <SelectItem value="details">{labels.detailDetails}</SelectItem>}
            </SelectContent>
          </Select>
        </FieldLabelRow>
      )}
    />
  );
}
