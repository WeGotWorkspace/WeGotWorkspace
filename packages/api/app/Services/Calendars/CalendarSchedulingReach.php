<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Services\Teams\TeamColleagues;

/**
 * Whether an iTIP message between two local users is delivered locally (inbox and
 * calendar copy) or treated like one to an external guest (Task #1923).
 *
 * An invite, update or cancel goes out locally when the recipient is the sender's
 * colleague ({@see TeamColleagues::isColleague}, so an admin reaches everyone). An
 * answer from an attendee (REPLY, REFRESH, COUNTER) travels back the way the invite
 * came: locally when the sender is the recipient's colleague. Without that, an
 * attendee outside an admin's Teams could not answer the admin's local invite.
 *
 * Inside a Project calendar (#2841) two people of the Project audience, a Team member and a
 * collaborator, reach each other locally in both directions, like colleagues within a Team.
 * That holds for that calendar only: the same pair elsewhere stays external.
 */
final class CalendarSchedulingReach
{
    private const ATTENDEE_METHODS = ['REPLY', 'REFRESH', 'COUNTER'];

    public function __construct(
        private readonly TeamColleagues $colleagues,
        private readonly CalendarSchedulingObjects $objects,
    ) {}

    /**
     * The calendar to judge a message on. An invite, update or cancel is judged on the calendar
     * the event is written to. An answer from an attendee is written to the attendee's own copy,
     * so it is judged on the calendar of the organizer's event (the recipient's), when there is one.
     */
    public function calendarFor(string $recipient, string $method, string $uid, ?int $writeCalendarId): ?int
    {
        if (! in_array(strtoupper(trim($method)), self::ATTENDEE_METHODS, true)) {
            return $writeCalendarId;
        }
        $event = $this->objects->organizerEvent($recipient, $uid);

        return $event === null ? $writeCalendarId : (int) $event['instance']->calendarid;
    }

    public function deliversLocally(string $sender, string $recipient, string $method, ?int $calendarId = null): bool
    {
        $answer = in_array(strtoupper(trim($method)), self::ATTENDEE_METHODS, true);

        return ($answer
            ? $this->colleagues->isColleague($recipient, $sender)
            : $this->colleagues->isColleague($sender, $recipient))
            || $this->inProjectAudience($sender, $recipient, $calendarId);
    }

    /** A typed address is rewritten to the canonical one only for someone the writer may find. */
    public function mayCanonicalise(string $writer, string $participant, ?int $calendarId = null): bool
    {
        return $this->colleagues->isColleague($writer, $participant)
            || $this->inProjectAudience($writer, $participant, $calendarId);
    }

    private function inProjectAudience(string $a, string $b, ?int $calendarId): bool
    {
        if ($calendarId === null) {
            return false;
        }
        $audience = $this->colleagues->projectAudienceForCalendar($calendarId);

        return $audience->contains($a) && $audience->contains($b);
    }
}
