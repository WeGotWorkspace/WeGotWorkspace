<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\CalendarCollectionMeta;
use App\Models\CalendarInstance;
use App\Models\Notification;
use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\CalendarSchedulingObjects;
use App\Services\Calendars\CollectionKind;
use App\Services\Notes\NotebookRepository;
use App\Services\Tasks\TaskListRepository;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;

/**
 * Recovers the references of calendar invite, RSVP and share notification
 * rows written before #3034 (spec section 6 of #3034).
 */
final class NotificationCalendarRecovery
{
    /** Which collections a share row is about, by its domain. */
    private const COLLECTION_KINDS = [
        'calendar' => CollectionKind::EventCalendar,
        'notes' => CollectionKind::Notebook,
        'tasks' => CollectionKind::TaskList,
    ];

    /** The key that holds a share row's api id, by its domain. */
    private const COLLECTION_ID_KEYS = [
        'calendar' => 'calendarId',
        'notes' => 'notebookId',
        'tasks' => 'taskListId',
    ];

    public function __construct(
        private readonly NotificationUsernames $usernames,
        private readonly CalendarSchedulingObjects $scheduling,
        private readonly CalendarRepository $calendars,
        private readonly NotebookRepository $notebooks,
        private readonly TaskListRepository $taskLists,
    ) {}

    /**
     * The uid from `navigate` (`?invite=`), else `tag`; the organizer from the
     * recipient's copy of the event, its ORGANIZER mapped to an account.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    public function invite(array $rows): array
    {
        $uids = [];
        /** @var array<string, list<string>> $uidsByReader */
        $uidsByReader = [];
        foreach ($rows as $row) {
            $uid = NotificationRowFacts::queryParam((string) $row->navigate, 'invite') ?? NotificationRowFacts::after((string) $row->tag, 'calendar.invite:');
            if ($uid !== null) {
                $uids[(string) $row->id] = $uid;
                $uidsByReader[strtolower((string) $row->principal)][] = $uid;
            }
        }
        /** @var array<string, string> $organizerAddress mailto by "reader uid" */
        $organizerAddress = [];
        foreach ($uidsByReader as $reader => $readerUids) {
            foreach ($this->scheduling->attendeeCopies((string) $reader, array_values(array_unique($readerUids))) as $uid => $copy) {
                $event = $this->firstEvent($this->scheduling->parse($copy['object']));
                $organizer = $event !== null && isset($event->ORGANIZER) ? trim((string) $event->ORGANIZER) : '';
                if ($organizer !== '') {
                    $organizerAddress[$reader.' '.$uid] = $organizer;
                }
            }
        }
        $usernames = $this->usernames->forAddresses(array_values(array_unique($organizerAddress)));

        $out = [];
        foreach ($rows as $row) {
            $uid = $uids[(string) $row->id] ?? null;
            $address = $uid === null ? null : ($organizerAddress[strtolower((string) $row->principal).' '.$uid] ?? null);
            $organizer = $address === null ? null : ($usernames[$address] ?? null);
            $out[(string) $row->id] = $organizer === null ? null : [...NotificationRowFacts::dataOf($row), 'uid' => $uid, 'organizerUsername' => $organizer];
        }

        return $out;
    }

    /**
     * The attendee from `tag` (`calendar.rsvp:<uid>:<attendee>`); without
     * that shape, the one attendee on the organizer's event whose CN, address
     * or local display name is the stored actor and whose PARTSTAT is the
     * stored status.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    public function rsvp(array $rows): array
    {
        $out = [];
        /** @var array<string, list<Notification>> $fallback by reader */
        $fallback = [];
        foreach ($rows as $row) {
            $data = NotificationRowFacts::dataOf($row);
            $uid = NotificationRowFacts::nonEmpty($data['uid'] ?? null);
            if ($uid === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $attendee = NotificationRowFacts::after((string) $row->tag, 'calendar.rsvp:'.$uid.':');
            if ($attendee !== null) {
                $out[(string) $row->id] = [...$data, 'attendee' => strtolower($attendee)];

                continue;
            }
            $fallback[strtolower((string) $row->principal)][] = $row;
        }
        foreach ($fallback as $reader => $readerRows) {
            $uids = array_values(array_unique(array_map(static fn (Notification $row): string => (string) NotificationRowFacts::dataOf($row)['uid'], $readerRows)));
            $events = $this->scheduling->forNotifications((string) $reader, [], $uids)[1];
            foreach ($readerRows as $row) {
                $data = NotificationRowFacts::dataOf($row);
                $found = $events[(string) $data['uid']] ?? null;
                $event = $found === null ? null : $this->firstEvent($this->scheduling->parse($found['object']));
                $attendee = $event === null ? null : $this->attendeeOf($event, trim((string) ($data['actor'] ?? '')), strtolower((string) ($data['participationStatus'] ?? '')));
                $out[(string) $row->id] = $attendee === null ? null : [...$data, 'attendee' => $attendee];
            }
        }

        return $out;
    }

    /** The one attendee whose CN, address or local display name is $actor and whose PARTSTAT is $status: a username, else the address. */
    private function attendeeOf(VEvent $event, string $actor, string $status): ?string
    {
        if ($actor === '' || ! isset($event->ATTENDEE)) {
            return null;
        }
        $candidates = [];
        foreach ($event->ATTENDEE as $line) {
            $address = strtolower(trim((string) $line));
            $partstat = strtolower(trim((string) ($line['PARTSTAT'] ?? '')));
            if ($partstat !== $status) {
                continue;
            }
            $bare = str_starts_with($address, 'mailto:') ? substr($address, strlen('mailto:')) : $address;
            $candidates[$address] = ['bare' => $bare, 'cn' => trim((string) ($line['CN'] ?? ''))];
        }
        $usernames = $this->usernames->forAddresses(array_map('strval', array_keys($candidates)));
        $matches = [];
        foreach ($candidates as $address => $candidate) {
            $username = $usernames[(string) $address] ?? null;
            if ($candidate['cn'] === $actor
                || $candidate['bare'] === strtolower($actor)
                || ($username !== null && CalendarRsvpNotify::actorLabel($username) === $actor)) {
                $matches[(string) $address] = $username ?? $candidate['bare'];
            }
        }
        if (count($matches) !== 1) {
            return null;
        }

        return (string) reset($matches);
    }

    /**
     * The calendar the row is about: of the recipient's inbound shares, the
     * one whose owner instance's api id today is the stored key, among
     * collections of the row's kind. None or several: the neutral line.
     *
     * @param  list<Notification>  $rows
     * @return array<string, array<string, mixed>|null>
     */
    public function collectionShared(array $rows): array
    {
        $actors = $this->usernames->byDisplayName(array_map(static fn (Notification $row): string => (string) (NotificationRowFacts::dataOf($row)['actor'] ?? ''), $rows));
        /** @var array<string, list<Notification>> $byReader */
        $byReader = [];
        foreach ($rows as $row) {
            $byReader[strtolower((string) $row->principal)][] = $row;
        }
        $out = [];
        foreach ($byReader as $reader => $readerRows) {
            $calendarIds = CalendarInstance::query()
                ->where('principaluri', 'principals/'.$reader)
                ->whereIn('access', [SharingPlugin::ACCESS_READ, SharingPlugin::ACCESS_READWRITE])
                ->pluck('calendarid')
                ->map(static fn ($id): int => (int) $id)
                ->unique()
                ->values()
                ->all();
            $owners = $calendarIds === [] ? [] : array_values(CalendarInstance::query()
                ->whereIn('calendarid', $calendarIds)
                ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
                ->orderBy('id')
                ->get()
                ->all());
            $kinds = $calendarIds === [] ? [] : CalendarCollectionMeta::query()
                ->whereIn('calendarid', $calendarIds)
                ->pluck('kind', 'calendarid')
                ->all();
            foreach ($readerRows as $row) {
                $data = NotificationRowFacts::dataOf($row);
                $domain = (string) $row->domain;
                $key = NotificationRowFacts::nonEmpty($data[self::COLLECTION_ID_KEYS[$domain] ?? 'collectionId'] ?? null)
                    ?? NotificationRowFacts::nonEmpty($data['collectionId'] ?? null);
                $kind = self::COLLECTION_KINDS[$domain] ?? null;
                $actor = $actors[trim((string) ($data['actor'] ?? ''))] ?? null;
                /** @var array<int, string> $candidates owner principal uri by calendar id */
                $candidates = [];
                foreach ($owners as $owner) {
                    $calendarId = (int) $owner->calendarid;
                    if ($key === null || $kind === null || ($kinds[$calendarId] ?? null) !== $kind->value) {
                        continue;
                    }
                    if ($this->apiIdFor($kind, $owner) === $key) {
                        $candidates[$calendarId] = strtolower((string) $owner->principaluri);
                    }
                }
                if (count($candidates) > 1 && $actor !== null) {
                    $candidates = array_filter($candidates, static fn (string $uri): bool => $uri === 'principals/'.$actor);
                }
                if (count($candidates) !== 1) {
                    $out[(string) $row->id] = null;

                    continue;
                }
                unset($data['actorUsername']);
                $facts = [...$data, 'internalCalendarId' => (int) array_key_first($candidates)];
                if ($actor !== null) {
                    $facts['actorUsername'] = $actor;
                }
                $out[(string) $row->id] = $facts;
            }
        }

        return $out;
    }

    private function apiIdFor(CollectionKind $kind, CalendarInstance $owner): string
    {
        return match ($kind) {
            CollectionKind::Notebook => $this->notebooks->apiIdForInstance($owner),
            CollectionKind::TaskList => $this->taskLists->apiIdForInstance($owner),
            default => $this->calendars->apiIdForInstance($owner),
        };
    }

    private function firstEvent(?VCalendar $calendar): ?VEvent
    {
        if ($calendar === null) {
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
}
