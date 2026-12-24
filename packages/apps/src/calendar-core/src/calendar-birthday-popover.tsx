import { Contact } from "lucide-react";
import { Button } from "@/button/src/button";
import type { CalendarEventSelectionOrigin } from "@/calendar-core/src/calendar-event-preview";
import { CalendarOverlayPopoverShell } from "@/calendar-core/src/calendar-overlay-popover-shell";
import type { CalendarUILabels } from "@/calendar-core/src/calendar-labels";
import {
  BIRTHDAYS_CALENDAR_COLOR,
  formatBirthdayWhen,
  type BirthdayOverlayMarker,
} from "@/calendar-core/src/calendar-birthday-overlay";
import { contactCardHref } from "@/lib/contacts-birthdays/contact-birthdays";
import "./calendar-task-due-popover.css";

export type CalendarBirthdayPopoverProps = {
  marker: BirthdayOverlayMarker;
  labels: CalendarUILabels;
  locale: string;
  origin?: CalendarEventSelectionOrigin;
  onClose: () => void;
  onOpenContact?: (href: string) => void;
};

/** Read-only preview of a birthday: the date, the age when known, the address book. */
export function CalendarBirthdayPopover({
  marker,
  labels,
  locale,
  origin,
  onClose,
  onOpenContact,
}: CalendarBirthdayPopoverProps) {
  const { birthday, date, age } = marker.occurrence;
  return (
    <CalendarOverlayPopoverShell
      open
      locale={locale}
      origin={origin}
      title={birthday.name}
      ariaLabel={marker.title}
      className="calendar-task-due-popover"
      bodyClassName="calendar-task-due-popover__body"
      titleClassName="calendar-task-due-popover__title"
      onClose={onClose}
    >
      <p className="calendar-task-due-popover__when">
        {formatBirthdayWhen(date, locale)}
        {age === undefined ? null : ` · ${labels.birthdayTurnsAge.replace("{age}", String(age))}`}
      </p>
      <p className="calendar-task-due-popover__list">
        <span
          className="calendar-task-due-popover__dot"
          style={{ background: BIRTHDAYS_CALENDAR_COLOR }}
          aria-hidden
        />
        <span>
          <span className="sr-only">{labels.birthdayAddressBookLabel}. </span>
          {birthday.addressBookName}
        </span>
      </p>
      {onOpenContact ? (
        <footer className="calendar-task-due-popover__footer">
          <Button
            label={labels.birthdayOpenInContacts}
            variant="outline"
            size="sm"
            onClick={() => onOpenContact(contactCardHref(birthday.cardId))}
            icon={<Contact className="size-3.5" aria-hidden />}
          />
        </footer>
      ) : null}
    </CalendarOverlayPopoverShell>
  );
}
