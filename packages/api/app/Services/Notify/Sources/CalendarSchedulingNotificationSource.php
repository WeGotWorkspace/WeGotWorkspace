<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Services\Calendars\CalendarSchedulingObjects;
use App\Services\Notify\CalendarInviteNotify;
use App\Services\Notify\CalendarRsvpNotify;
use App\Services\Notify\NotificationCopyFormatter;
use App\Services\Notify\NotificationSource;
use App\Services\Threads\ThreadAuthorNames;
use DateTimeImmutable;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Property\ICalendar\DateTime;

/**
 * calendar.invite and calendar.rsvp from the event (#3034, chunk B3). A row
 * keeps the event's uid, the organizer's username or the attendee (a
 * username, or a guest's email), the reply and the dates; the event's title
 * and place and the people's names are read when the row is shown.
 *
 * An invite reads the recipient's own copy of the event. A reply reads the
 * organizer's event as reply delivery finds it
 * ({@see CalendarSchedulingObjects::organizerEvents}): the reader's own
 * calendars first, then Team, write-shared and Project calendars, all in a
 * fixed number of queries. No event: nothing.
 */
final class CalendarSchedulingNotificationSource implements NotificationSource
{
    /** What an invite row keeps. */
    private const INVITE_REFERENCES = ['end', 'groupSlug', 'organizerUsername', 'projectId', 'start', 'uid'];

    /** What a reply row keeps. */
    private const RSVP_REFERENCES = ['attendee', 'end', 'groupSlug', 'participationStatus', 'projectId', 'start', 'uid'];

    /** Copied text that rows written before chunk B3 carry. */
    private const TEXT_KEYS = ['actor', 'location', 'summary'];

    public function __construct(
        private readonly CalendarSchedulingObjects $scheduling,
    ) {}

    public function kinds(): array
    {
        return ['calendar.'.CalendarInviteNotify::ACTION, 'calendar.'.CalendarRsvpNotify::ACTION];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }
        if (! is_string($data['uid'] ?? null) || $data['uid'] === '') {
            return false;
        }

        return is_string($data['organizerUsername'] ?? null) || is_string($data['attendee'] ?? null);
    }

    public function references(array $facts): array
    {
        $keys = array_key_exists('attendee', $facts) ? self::RSVP_REFERENCES : self::INVITE_REFERENCES;

        return array_intersect_key($facts, array_flip($keys));
    }

    public function resolve(string $reader, array $rows): array
    {
        $inviteUids = [];
        $rsvpUids = [];
        $usernames = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            if ((string) $row->action === CalendarRsvpNotify::ACTION) {
                $rsvpUids[] = (string) ($data['uid'] ?? '');
            } else {
                $inviteUids[] = (string) ($data['uid'] ?? '');
            }
            $person = (string) ($data['organizerUsername'] ?? ($data['attendee'] ?? ''));
            if ($person !== '' && ! str_contains($person, '@')) {
                $usernames[] = $person;
            }
        }
        $copies = $this->scheduling->attendeeCopies($reader, $inviteUids);
        $organized = $this->scheduling->organizerEvents($reader, $rsvpUids);
        $names = ThreadAuthorNames::lookup(array_values(array_unique($usernames)));

        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $uid = (string) $data['uid'];
            if ((string) $row->action === CalendarRsvpNotify::ACTION) {
                $calendar = isset($organized[$uid]) ? $this->scheduling->parse($organized[$uid]['object']) : null;
                $event = $calendar === null ? null : $this->occurrence($calendar, $data['start'] ?? null);
                $out[(string) $row->id] = $event === null ? null : $this->rsvpFacts($data, $event, $names);

                continue;
            }
            $calendar = isset($copies[$uid]) ? $this->scheduling->parse($copies[$uid]['object']) : null;
            $event = $calendar === null ? null : $this->occurrence($calendar, null);
            $out[(string) $row->id] = $event === null ? null : $this->inviteFacts($data, $event, $names);
        }

        return $out;
    }

    /**
     * The master VEVENT, or the first override when the object has no master.
     * With a stored `start`, the override that starts then (or whose
     * RECURRENCE-ID is that start) wins.
     */
    private function occurrence(VCalendar $calendar, mixed $start): ?VEvent
    {
        $master = null;
        $first = null;
        foreach ($calendar->select('VEVENT') as $event) {
            if (! $event instanceof VEvent) {
                continue;
            }
            if (! isset($event->{'RECURRENCE-ID'})) {
                $master ??= $event;

                continue;
            }
            $first ??= $event;
            if (is_string($start) && $start !== '' && $this->startsAt($event, $start)) {
                return $event;
            }
        }

        return $master ?? $first;
    }

    private function startsAt(VEvent $event, string $start): bool
    {
        foreach (['DTSTART', 'RECURRENCE-ID'] as $name) {
            $property = $event->{$name} ?? null;
            if (! $property instanceof DateTime) {
                continue;
            }
            $at = DateTimeImmutable::createFromInterface($property->getDateTime());
            // All day: the date; else the same instant, whatever its offset.
            $same = ! $property->hasTime()
                ? NotificationCopyFormatter::dateFact($at, true) === $start
                : ! NotificationCopyFormatter::isDateOnly($start)
                    && NotificationCopyFormatter::parseDate($start)?->getTimestamp() === $at->getTimestamp();
            if ($same) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  array<string, string>  $names
     * @return array<string, mixed>
     */
    private function inviteFacts(array $data, VEvent $event, array $names): array
    {
        $organizer = (string) ($data['organizerUsername'] ?? '');
        $location = isset($event->LOCATION) ? trim((string) $event->LOCATION) : '';

        return [
            ...$data,
            'actor' => $organizer === '' ? 'Someone' : ($names[$organizer] ?? $organizer),
            'summary' => trim((string) ($event->SUMMARY ?? '')),
            'location' => $location !== '' ? $location : null,
        ];
    }

    /**
     * A local attendee is named by their account, never the event's CN; a
     * guest by the CN on their own ATTENDEE line, else their email.
     *
     * @param  array<string, mixed>  $data
     * @param  array<string, string>  $names
     * @return array<string, mixed>
     */
    private function rsvpFacts(array $data, VEvent $event, array $names): array
    {
        $attendee = (string) ($data['attendee'] ?? '');
        $actor = str_contains($attendee, '@')
            ? ($this->guestName($event, $attendee) ?? $attendee)
            : ($names[$attendee] ?? $attendee);

        return [
            ...$data,
            'actor' => $actor === '' ? 'Someone' : $actor,
            'summary' => trim((string) ($event->SUMMARY ?? '')),
        ];
    }

    private function guestName(VEvent $event, string $email): ?string
    {
        if (! isset($event->ATTENDEE)) {
            return null;
        }
        foreach ($event->ATTENDEE as $line) {
            $address = strtolower(trim((string) $line));
            if (str_starts_with($address, 'mailto:')) {
                $address = substr($address, strlen('mailto:'));
            }
            if ($address !== strtolower($email)) {
                continue;
            }
            $cn = trim((string) ($line['CN'] ?? ''));

            return $cn !== '' ? mb_substr($cn, 0, 120) : null;
        }

        return null;
    }
}
