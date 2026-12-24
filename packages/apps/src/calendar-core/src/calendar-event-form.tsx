import { MapPin } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarMeetCard } from "@/calendar-core/src/calendar-meet-card";
import {
  meetingHrefFromLocation,
  type CalendarMeetOperations,
} from "@/lib/meetings/calendar-meet-link";
import type { RecurrenceEditScope } from "@/calendar-core/src/calendar-recurrence-scope";
import { FieldLabelRow, FieldLabelRowIconLabels } from "@/ui/field-label-row";
import { Input } from "@/ui/input";
import { resolveLocale } from "@/lib/calendar-elements/utils/Locale";
import {
  isSessionEventInvitee,
  isSessionEventOrganizer,
  sessionEventInviteeStatus,
  type CalendarInvitee,
} from "@/lib/models/calendar-attendees";
import type { ContactCard } from "@/lib/models/contacts-types";
import { CalendarEventFormSecondary } from "@/calendar-core/src/calendar-event-form-secondary";
import { CalendarMeetChannelEmailDialog } from "@/calendar-core/src/calendar-meet-channel-email-dialog";
import { useCalendarMeetChannelEmailCollision } from "@/calendar-core/src/use-calendar-meet-channel-email";
import { calendarRespondStatus } from "@/calendar-core/src/calendar-rsvp-actions";
import { CalendarMeetJoin } from "@/calendar-core/src/calendar-meet-join";
import { CalendarEventFormFooter } from "@/calendar-core/src/calendar-event-form-footer";
import type { CalendarInfo } from "@/lib/models/calendar-types";
import type { CalendarSchedulingRespondStatus } from "@/lib/api/wgw/calendar-scheduling";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import {
  calendarEventFormIsValid,
  patchCalendarEventForm,
  type CalendarEventFormValue,
} from "@/calendar-core/src/calendar-editor-model";
import { CalendarEventFormRecurrence } from "@/calendar-core/src/calendar-event-form-recurrence";
import { CalendarEventFormShowAs } from "@/calendar-core/src/calendar-event-form-show-as";
import { CalendarEventFormTitle } from "@/calendar-core/src/calendar-event-form-title";
import { CalendarEventFormWhen } from "@/calendar-core/src/calendar-event-form-when";
import { isCalendarEventFormReadOnly } from "@/calendar-core/src/calendar-collection-write";
import type { ControlSize } from "@/ui/control-size";
import { cn } from "@/lib/utils";
import { useProjectInvitees } from "@/lib/projects/use-project-people";
import "./calendar-event-dialog.css";

export type CalendarEventFormLayout = {
  hideCalendarPicker?: boolean;
  hideLocation?: boolean;
  hideWhen?: boolean;
  hideRecurrence?: boolean;
  hideAlarms?: boolean;
  hideShowAs?: boolean;
  hideInvitees?: boolean;
  hideNotes?: boolean;
  /** Meeting URL is copy-only; no generate menu or channel picker. */
  meetCopyOnly?: boolean;
  /**
   * Participants right after the meeting link, and `afterMeetAccessory` after them
   * (Meet's New meeting: who comes first, then when).
   */
  inviteesFirst?: boolean;
};

export type CalendarEventFormProps = {
  /** `invitation` = invitee details popover: fields read-only except calendar; RSVP footer. */
  mode: "create" | "edit" | "invitation";
  form: CalendarEventFormValue;
  calendars: CalendarInfo[];
  labels: CalendarUILabels;
  /** BCP 47 tag; defaults to the same resolver the Lit calendar surface uses. */
  locale?: string;
  busy?: boolean;
  submitLabel?: string;
  /**
   * Rendered after Meet in the Location+Meet group, or after the participants with
   * `layout.inviteesFirst` (e.g. Meet's Schedule switch).
   */
  afterMeetAccessory?: ReactNode;
  className?: string;
  layout?: CalendarEventFormLayout;
  /** Extra gate on Save/Create (ANDed with form validity). */
  canSubmit?: boolean;
  onChange: (next: CalendarEventFormValue) => void;
  onClose: () => void;
  onSave: (scope?: RecurrenceEditScope) => void;
  onDelete?: () => void;
  /** Saved event being edited (master id): its own copies never make an invitee busy. */
  availabilityEventId?: string;
  recurrenceId?: string;
  recurrenceSaveScope?: RecurrenceEditScope;
  thisInstanceLocked?: boolean;
  meetOperations?: CalendarMeetOperations;
  workspaceOrigin?: string;
  sessionUsername?: string;
  /** The viewer's name, for their own participant row. */
  sessionDisplayName?: string;
  onJoinMeeting?: (href: string) => void;
  invitees?: CalendarInvitee[];
  contactCards?: ContactCard[];
  onRefreshContactCards?: () => void;
  canSubmitEmail?: boolean;
  /** The viewer is in no Team and has nobody to pick (#1924). */
  noTeam?: boolean;
  sessionEmail?: string;
  onRsvp?: (
    status: CalendarSchedulingRespondStatus,
    calendarId?: string,
  ) => void | boolean | Promise<void | boolean>;
  /** Collision dialog surface class (defaults to calendar dialog surface). */
  collisionContentClassName?: string;
  /** When false, skip autofocus on the title (popover hosts focus on the shell). */
  autoFocusTitle?: boolean;
  /**
   * Shared control height for Inputs / Selects / LocaleDatePicker / buttons.
   * Dialogs and the interactive details popover use `sm` (32px) at every breakpoint.
   */
  controlSize?: ControlSize;
  /**
   * `caption` (default): two-column rows with captions, the dialog norm.
   * `icon`: an icon in front of each field and one column (the event popover).
   */
  fieldLabels?: "caption" | "icon";
  /**
   * The host saves each change as it is made (list mode's detail pane): no Save/Cancel,
   * and an invitee's answer is sent at once.
   */
  autosave?: boolean;
  /**
   * The calendar dropdown above a large title, as in Tasks and Notes (the event dialog
   * and list mode's detail pane). Off: a Title row (the popover, Meet).
   */
  heading?: boolean;
};

/** Editable event fields + footer shared by the create dialog and interactive details popover. */
export function CalendarEventForm({
  mode,
  form,
  calendars,
  labels,
  locale: localeProp,
  busy = false,
  submitLabel,
  afterMeetAccessory,
  className,
  layout,
  canSubmit = true,
  onChange,
  onClose,
  onSave,
  onDelete,
  invitees = [],
  contactCards = [],
  onRefreshContactCards,
  canSubmitEmail = true,
  noTeam = false,
  sessionEmail,
  onRsvp,
  recurrenceId,
  availabilityEventId,
  recurrenceSaveScope,
  thisInstanceLocked = false,
  meetOperations,
  workspaceOrigin = typeof window !== "undefined" ? window.location.origin : "",
  sessionUsername,
  sessionDisplayName,
  onJoinMeeting,
  collisionContentClassName = "calendar-dialog-surface calendar-event-dialog",
  autoFocusTitle = true,
  controlSize = "sm",
  fieldLabels = "caption",
  autosave = false,
  heading = false,
}: CalendarEventFormProps) {
  const locale = useMemo(() => resolveLocale(localeProp), [localeProp]);
  // The viewer as a teammate, so their own participant row reads like the others.
  const self = useMemo<CalendarInvitee | undefined>(
    () =>
      sessionUsername
        ? {
            username: sessionUsername,
            email: sessionEmail ?? "",
            name: sessionDisplayName ?? "",
          }
        : undefined,
    [sessionDisplayName, sessionEmail, sessionUsername],
  );
  const locationId = useId();
  const invitationMode = mode === "invitation";
  const isOrganizer = isSessionEventOrganizer(form.attendees, sessionEmail, invitees);
  const isInvitee = isSessionEventInvitee(form.attendees, sessionEmail, invitees);
  const inviteeRsvp = sessionEventInviteeStatus(form.attendees, sessionEmail, invitees);
  const incomingRsvp = calendarRespondStatus(inviteeRsvp);
  const calendar = calendars.find((entry) => entry.id === form.calendarId);
  // Inside a Project the picker also offers the Project's collaborators (#2841).
  const pickerInvitees = useProjectInvitees(invitees, calendar?.projectId);
  const readOnly =
    invitationMode ||
    isCalendarEventFormReadOnly({
      mode: mode === "create" ? "create" : "edit",
      calendar,
      isOrganizer,
    });
  const fieldsDisabled = busy || readOnly;
  const inviteeCanRespond = mode === "edit" && Boolean(onRsvp) && isInvitee;
  // With autosave an invitee answers with the RSVP buttons, as on an invitation.
  const showInviteeRsvp = inviteeCanRespond && !autosave;
  /** Answers go out at once (an invitation, or an invitee in the autosaving pane). */
  const answersAtOnce = invitationMode || (autosave && inviteeCanRespond);
  const showInvitationRsvp = answersAtOnce && Boolean(onRsvp);
  const showSaveCancel = !autosave && !invitationMode && (!readOnly || showInviteeRsvp);
  const showFooter =
    showSaveCancel || showInvitationRsvp || showInviteeRsvp || (Boolean(onDelete) && !readOnly);
  const calendarPickerInteractive = invitationMode || inviteeCanRespond;
  const [draftCalendarId, setDraftCalendarId] = useState(form.calendarId);
  const [draftRsvp, setDraftRsvp] = useState<CalendarSchedulingRespondStatus | "">(
    incomingRsvp ?? "",
  );
  const abandonStagedReserveRef = useRef<(() => void) | null>(null);
  // Draft Meet reserve TTL only — edit persist scope is asked at save.
  const meetReserveScope = thisInstanceLocked
    ? "thisInstance"
    : (recurrenceSaveScope ?? "thisAndFuture");

  const dismiss = () => {
    abandonStagedReserveRef.current?.();
    onClose();
  };

  useEffect(() => {
    setDraftCalendarId(form.calendarId);
    setDraftRsvp(incomingRsvp ?? "");
  }, [form.calendarId, incomingRsvp]);

  const valid = calendarEventFormIsValid(form);

  const {
    commitForm,
    trySave,
    collisionOpen,
    collisionBusy,
    showEmailGuestHint,
    cancelCollision,
    applyChoice,
  } = useCalendarMeetChannelEmailCollision({
    form,
    invitees,
    open: true,
    workspaceOrigin,
    meetOperations,
    calendar,
    username: sessionUsername,
    recurrenceId,
    recurrenceSaveScope: meetReserveScope,
    onChange,
    onSave,
  });

  const set = <K extends keyof CalendarEventFormValue>(
    key: K,
    value: CalendarEventFormValue[K],
  ) => {
    commitForm(
      patchCalendarEventForm(form, { [key]: value } as Partial<CalendarEventFormValue>, {
        calendars,
      }),
    );
  };

  const inviteesFirst = Boolean(layout?.inviteesFirst) && !layout?.hideInvitees;
  const secondary = (parts: {
    hideInvitees?: boolean;
    hideAlarms?: boolean;
    hideNotes?: boolean;
  }) => (
    <CalendarEventFormSecondary
      form={form}
      labels={labels}
      invitees={pickerInvitees}
      contactCards={contactCards}
      onRefreshContactCards={onRefreshContactCards}
      busy={busy}
      readOnly={readOnly}
      fieldsDisabled={fieldsDisabled}
      canSubmitEmail={canSubmitEmail}
      noTeam={noTeam}
      sessionEmail={sessionEmail}
      self={self}
      controlSize={controlSize}
      meetEmailGuestHint={showEmailGuestHint ? labels.eventMeetEmailGuestsNoAccessHint : undefined}
      {...parts}
      availabilityEventId={availabilityEventId}
      onFieldChange={set}
    />
  );

  const saveLabel =
    submitLabel ??
    (showInviteeRsvp ? labels.save : mode === "edit" ? labels.saveChanges : labels.save);

  const fields = (
    <div className="calendar-event-dialog__fields">
      <CalendarEventFormTitle
        variant={heading ? "heading" : "row"}
        form={form}
        calendars={calendars}
        labels={labels}
        controlSize={controlSize}
        busy={busy}
        readOnly={readOnly}
        fieldsDisabled={fieldsDisabled}
        autoFocusTitle={autoFocusTitle}
        hideCalendarPicker={layout?.hideCalendarPicker}
        calendarPickerInteractive={calendarPickerInteractive}
        showInviteeRsvp={showInviteeRsvp}
        invitationMode={answersAtOnce}
        draftCalendarId={draftCalendarId}
        incomingRsvp={incomingRsvp}
        onDraftCalendarIdChange={setDraftCalendarId}
        onRsvp={onRsvp}
        onFieldChange={set}
      />

      <div className="calendar-event-dialog__field-group calendar-event-dialog__field-group--place">
        {layout?.hideLocation ? null : (
          <FieldLabelRow
            className="calendar-event-dialog__field calendar-event-dialog__field--location"
            layout="inline"
            fill
            label={labels.eventLocationLabel}
            labelIcon={<MapPin aria-hidden />}
            htmlFor={locationId}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Input
                id={locationId}
                size={controlSize}
                value={form.location}
                onChange={(event) => set("location", event.target.value)}
                placeholder={labels.eventLocationPlaceholder}
                disabled={fieldsDisabled}
              />
              {/* A call URL in the location (no meeting link of its own): Join sits next to it. */}
              {!form.meetingUrl.trim() && meetingHrefFromLocation(form.location) ? (
                <CalendarMeetJoin
                  href={meetingHrefFromLocation(form.location)}
                  labels={labels}
                  workspaceOrigin={workspaceOrigin}
                  meetOperations={meetOperations}
                  appearance="icon"
                  size={controlSize}
                  onJoin={onJoinMeeting}
                />
              ) : null}
            </div>
          </FieldLabelRow>
        )}

        <CalendarMeetCard
          className="calendar-event-dialog__field calendar-event-dialog__field--meet"
          presentation="field"
          form={form}
          labels={labels}
          calendar={calendar}
          username={sessionUsername}
          workspaceOrigin={workspaceOrigin}
          recurrenceId={recurrenceId}
          recurrenceSaveScope={meetReserveScope}
          thisInstanceLocked={thisInstanceLocked}
          meetOperations={meetOperations}
          disabled={fieldsDisabled}
          readOnly={readOnly}
          copyOnly={invitationMode || layout?.meetCopyOnly}
          controlSize={controlSize}
          emailGuestHint={showEmailGuestHint ? labels.eventMeetEmailGuestsNoAccessHint : undefined}
          onChange={commitForm}
          abandonStagedReserveRef={abandonStagedReserveRef}
          onJoin={onJoinMeeting}
        />

        {inviteesFirst ? null : afterMeetAccessory}
      </div>

      {inviteesFirst ? (
        <>
          {secondary({ hideAlarms: true, hideNotes: true })}
          {afterMeetAccessory}
        </>
      ) : null}

      {layout?.hideWhen ? null : (
        <CalendarEventFormWhen
          form={form}
          labels={labels}
          locale={locale}
          controlSize={controlSize}
          disabled={fieldsDisabled}
          onFieldChange={set}
        />
      )}

      {layout?.hideRecurrence ? null : (
        <CalendarEventFormRecurrence
          form={form}
          labels={labels}
          locale={locale}
          controlSize={controlSize}
          disabled={fieldsDisabled}
          onChange={onChange}
          onFieldChange={set}
        />
      )}

      {layout?.hideShowAs ? null : (
        <CalendarEventFormShowAs
          form={form}
          labels={labels}
          disabled={fieldsDisabled}
          onFieldChange={set}
        />
      )}

      {secondary({
        hideInvitees: layout?.hideInvitees || inviteesFirst,
        hideAlarms: layout?.hideAlarms,
        hideNotes: layout?.hideNotes,
      })}
    </div>
  );

  return (
    <>
      <form
        className={cn(
          "calendar-event-dialog__form",
          controlSize === "sm" && "calendar-event-dialog__form--compact",
          fieldLabels === "icon" && "calendar-event-dialog__form--icons",
          className,
        )}
        lang={locale}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          if (showInviteeRsvp) {
            if (!draftRsvp) return;
            const previous = incomingRsvp ?? "";
            void Promise.resolve(onRsvp?.(draftRsvp, draftCalendarId || undefined)).catch(() => {
              setDraftRsvp(previous);
            });
            return;
          }
          if (readOnly || !valid) return;
          // Do not pre-supply Meet/recurrence scope — controller asks via
          // CalendarRecurrenceScopeDialog for repeating events.
          trySave();
        }}
      >
        {fieldLabels === "icon" ? (
          <FieldLabelRowIconLabels>{fields}</FieldLabelRowIconLabels>
        ) : (
          fields
        )}

        {showFooter ? (
          <CalendarEventFormFooter
            mode={mode}
            labels={labels}
            busy={busy}
            controlSize={controlSize}
            readOnly={readOnly}
            valid={valid}
            canSubmit={canSubmit}
            saveLabel={saveLabel}
            showInvitationRsvp={showInvitationRsvp}
            showInviteeRsvp={showInviteeRsvp}
            showSaveCancel={showSaveCancel}
            inviteeRsvp={inviteeRsvp}
            draftRsvp={draftRsvp}
            draftCalendarId={draftCalendarId}
            onDraftRsvpChange={setDraftRsvp}
            onRsvp={onRsvp}
            onDelete={onDelete}
            onDismiss={dismiss}
          />
        ) : null}
      </form>
      <CalendarMeetChannelEmailDialog
        open={collisionOpen}
        labels={labels}
        busy={busy || collisionBusy}
        contentClassName={collisionContentClassName}
        onOpenChange={(next) => {
          if (!next) cancelCollision();
        }}
        onChoice={(choice) => {
          void applyChoice(choice);
        }}
      />
    </>
  );
}
