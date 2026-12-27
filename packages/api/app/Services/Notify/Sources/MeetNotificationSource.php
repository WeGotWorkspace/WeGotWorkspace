<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\MeetReservation;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Meet\MeetReservationService;
use App\Services\Notify\MeetStartedNotify;
use App\Services\Notify\NotificationSource;
use App\Services\Threads\ThreadAuthorNames;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

/**
 * meet.started from its room (#3034, chunk B1). A row keeps the room, its
 * channel, the reservation events' uids and the starter's username; the
 * starter's name and the room's name are read when the row is shown.
 *
 * A reader may read it while they can open the room's channel, hold the
 * reservation event in a calendar they own (an attendee off the roster), or
 * hold the reservation itself. Otherwise it resolves to nothing. The room's
 * name follows {@see MeetReservationService::roomName}:
 * the channel's name, none for a DM or a room in no channel, and none when
 * it is empty or equals the room id.
 */
final class MeetNotificationSource implements NotificationSource
{
    /** What a meet.started row keeps: ids, the username, the channel kind, the scope. */
    private const REFERENCES = [
        'actorUsername',
        'channelUri',
        'kind',
        'room',
        'uids',
    ];

    /** Copied text that rows written before chunk B1 carry. */
    private const TEXT_KEYS = ['actor', 'roomName'];

    public function __construct(private readonly ChatChannelRepository $channels) {}

    public function kinds(): array
    {
        return ['meet.'.MeetStartedNotify::ACTION];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_string($data['room'] ?? null) && $data['room'] !== '';
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        /** @var array<string, CalendarInstance> $channels by channel uri */
        $channels = [];
        foreach ($this->channels->accessibleChatInstances($reader) as $instance) {
            $channels[(string) $instance->uri] = $instance;
        }

        /** @var array<string, array<string, mixed>> $off rows whose channel the reader cannot open */
        $off = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            if (! isset($channels[(string) ($data['channelUri'] ?? '')])) {
                $off[(string) $row->id] = $data;
            }
        }
        $heldUids = $this->heldUids($reader, $off);
        $heldRooms = $this->heldRooms($reader, $off);
        $channelNames = $this->channelNames($off);

        $names = ThreadAuthorNames::lookup(array_values(array_unique(array_map(
            static fn ($row): string => (string) ((is_array($row->data) ? $row->data : [])['actorUsername'] ?? ''),
            $rows,
        ))));

        $out = [];
        foreach ($rows as $row) {
            $id = (string) $row->id;
            $data = is_array($row->data) ? $row->data : [];
            $channelUri = (string) ($data['channelUri'] ?? '');
            $channel = $channels[$channelUri] ?? null;
            if ($channel !== null) {
                $out[$id] = $this->facts($data, (string) ($channel->displayname ?? ''), $names);

                continue;
            }
            $mayRead = isset($heldRooms[(string) $data['room']]);
            foreach (self::uidsOf($data) as $uid) {
                $mayRead = $mayRead || isset($heldUids[$uid]);
            }
            $out[$id] = $mayRead ? $this->facts($data, $channelNames[$channelUri] ?? '', $names) : null;
        }

        return $out;
    }

    /**
     * Uids of these rows' reservation events that the reader holds in a
     * calendar they own: one query for the calendars, one for the events.
     *
     * @param  array<string, array<string, mixed>>  $rows
     * @return array<string, true>
     */
    private function heldUids(string $reader, array $rows): array
    {
        $uids = array_values(array_unique(array_merge([], ...array_values(array_map(self::uidsOf(...), $rows)))));
        if ($uids === []) {
            return [];
        }
        $calendars = CalendarInstance::query()
            ->where('principaluri', 'principals/'.$reader)
            ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
            ->pluck('calendarid')
            ->all();
        if ($calendars === []) {
            return [];
        }

        return array_fill_keys(CalendarObject::query()
            ->whereIn('calendarid', $calendars)
            ->whereIn('uid', $uids)
            ->where('componenttype', 'VEVENT')
            ->pluck('uid')
            ->map(static fn ($uid): string => (string) $uid)
            ->all(), true);
    }

    /**
     * @param  array<string, mixed>  $data
     * @return list<string>
     */
    private static function uidsOf(array $data): array
    {
        $uids = is_array($data['uids'] ?? null) ? $data['uids'] : [];

        return array_values(array_filter(
            array_map(static fn ($uid): string => is_string($uid) ? $uid : '', $uids),
            static fn (string $uid): bool => $uid !== '',
        ));
    }

    /**
     * Rooms whose reservation the reader owns or made.
     *
     * @param  array<string, array<string, mixed>>  $rows
     * @return array<string, true>
     */
    private function heldRooms(string $reader, array $rows): array
    {
        $rooms = array_values(array_unique(array_map(static fn (array $data): string => (string) $data['room'], $rows)));
        if ($rooms === []) {
            return [];
        }
        $principal = 'u:'.$reader;

        return array_fill_keys(MeetReservation::query()
            ->whereIn('id', $rooms)
            ->where(static fn ($query) => $query->where('owner_principal', $principal)->orWhere('created_by', $principal))
            ->pluck('id')
            ->map(static fn ($id): string => (string) $id)
            ->all(), true);
    }

    /**
     * The owner's name for the channels of rows the reader reads without
     * being on the roster.
     *
     * @param  array<string, array<string, mixed>>  $rows
     * @return array<string, string> by channel uri
     */
    private function channelNames(array $rows): array
    {
        $uris = array_values(array_unique(array_filter(array_map(
            static fn (array $data): string => (string) ($data['channelUri'] ?? ''),
            $rows,
        ))));
        if ($uris === []) {
            return [];
        }

        return CalendarInstance::query()
            ->whereIn('uri', $uris)
            ->where('access', SharingPlugin::ACCESS_SHAREDOWNER)
            ->pluck('displayname', 'uri')
            ->map(static fn ($name): string => (string) $name)
            ->all();
    }

    /**
     * The facts the formatter reads, as the row stored them before #3034.
     *
     * @param  array<string, mixed>  $data
     * @param  array<string, string>  $names
     * @return array<string, mixed>
     */
    private function facts(array $data, string $channelName, array $names): array
    {
        $actor = (string) ($data['actorUsername'] ?? '');
        $name = trim($channelName);
        $hasName = ($data['kind'] ?? null) !== 'dm'
            && (string) ($data['channelUri'] ?? '') !== ''
            && $name !== ''
            && $name !== (string) $data['room'];

        return [
            ...$data,
            'actor' => $actor === '' ? 'Someone' : ($names[$actor] ?? $actor),
            'roomName' => $hasName ? $name : null,
        ];
    }
}
