<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Services\Calendars\CalendarPrincipalAddresses;
use App\Services\Calendars\CalendarSchedulingObjects;
use App\Services\Notify\CalendarInviteNotify;
use App\Services\Notify\CalendarRsvpNotify;
use App\Services\Notify\NotificationSource;
use App\Services\Threads\ThreadAuthorNames;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Reader;

/**
 * calendar.invite and calendar.rsvp from the event (#3034, chunk B3). A row
 * keeps the event's uid, the organizer's username or the attendee (a
 * username, or a guest's email), the reply and the dates; the event's title
 * and place and the people's names are read when the row is shown.
 *
 * An invite reads the recipient's own copy of the event. A reply reads the
 * organizer's event as reply delivery finds it
 * ({@see CalendarSchedulingObjects::organizerEvent}): the reader's own
 * calendars first, in one query for all rows, then Team, write-shared and
 * Project calendars per event. No event: nothing.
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
        private readonly CalendarPrincipalAddresses $addresses,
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
        $uids = [];
        foreach ($rows as $row) {
            $uids[] = (string) ((is_array($row->data) ? $row->data : [])['uid'] ?? '');
        }
        $owned = $this->ownedEvents($reader, array_values(array_unique(array_filter($uids))));

        $usernames = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $person = (string) ($data['organizerUsername'] ?? ($data['attendee'] ?? ''));
            if ($person !== '' && ! str_contains($person, '@')) {
                $usernames[] = $person;
            }
        }
        $names = ThreadAuthorNames::lookup(array_values(array_unique($usernames)));

        $organized = [];
        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $uid = (string) $data['uid'];
            if ((string) $row->action === CalendarRsvpNotify::ACTION) {
                $event = $organized[$uid] ??= $this->organizerEvent($reader, $uid, $owned[$uid] ?? null);
                $out[(string) $row->id] = $event === null ? null : $this->rsvpFacts($data, $event, $names);

                continue;
            }
            $event = $owned[$uid] ?? null;
            $out[(string) $row->id] = $event === null ? null : $this->inviteFacts($data, $event, $names);
        }

        return $out;
    }

    /**
     * The master VEVENT of each uid in a calendar the reader owns: one query
     * for the calendars, one for the events.
     *
     * @param  list<string>  $uids
     * @return array<string, VEvent>
     */
    private function ownedEvents(string $reader, array $uids): array
    {
        if ($uids === []) {
            return [];
        }
        $calendars = CalendarInstance::query()
            ->where('principaluri', 'principals/'.$reader)
            ->whereIn('access', [SharingPlugin::ACCESS_NOTSHARED, SharingPlugin::ACCESS_SHAREDOWNER])
            ->pluck('calendarid')
            ->all();
        if ($calendars === []) {
            return [];
        }
        $out = [];
        $objects = CalendarObject::query()
            ->whereIn('calendarid', $calendars)
            ->whereIn('uid', $uids)
            ->where('componenttype', 'VEVENT')
            ->get(['uid', 'calendardata']);
        foreach ($objects as $object) {
            $event = $this->master($object);
            if ($event !== null) {
                $out[(string) $object->uid] ??= $event;
            }
        }

        return $out;
    }

    /**
     * The reader's event as its organizer: the owned copy when its ORGANIZER
     * is the reader, else the lookup reply delivery uses.
     */
    private function organizerEvent(string $reader, string $uid, ?VEvent $owned): ?VEvent
    {
        if ($owned !== null && $this->isOrganizer($reader, $owned)) {
            return $owned;
        }
        $found = $this->scheduling->organizerEvent($reader, $uid);

        return $found === null ? null : $this->master($found['object']);
    }

    private function isOrganizer(string $reader, VEvent $event): bool
    {
        if (! isset($event->ORGANIZER)) {
            return false;
        }
        $principal = $this->addresses->principalForMailto((string) $event->ORGANIZER);

        return $principal !== null && (string) $principal->uri === 'principals/'.$reader;
    }

    private function master(CalendarObject $object): ?VEvent
    {
        $raw = is_string($object->calendardata) ? $object->calendardata : '';
        if ($raw === '') {
            return null;
        }
        try {
            $calendar = Reader::read($raw);
        } catch (\Throwable) {
            return null;
        }
        if (! $calendar instanceof VCalendar) {
            return null;
        }
        $first = null;
        foreach ($calendar->select('VEVENT') as $event) {
            if (! $event instanceof VEvent) {
                continue;
            }
            if (! isset($event->{'RECURRENCE-ID'})) {
                return $event;
            }
            $first ??= $event;
        }

        return $first;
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
