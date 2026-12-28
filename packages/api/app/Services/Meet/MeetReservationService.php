<?php

declare(strict_types=1);

namespace App\Services\Meet;

use App\Events\EventDispatch;
use App\Exceptions\RealtimeApiException;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\MeetReservation;
use App\Services\Admin\AdminConstants;
use App\Services\Calendars\CalendarMeetLinkHref;
use App\Services\Calendars\CalendarObjectFacts;
use App\Services\Calendars\CalendarPrincipalAddresses;
use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\Conversion\LocationConversionSupport;
use App\Services\Chat\ChatChannelRepository;
use App\Services\Notify\MeetStartedNotify;
use App\Services\Notify\NotificationProjects;
use App\Services\Settings\GroupMembershipResolver;
use DateTimeInterface;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Carbon;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Reader;

/**
 * Reservation persistence for Meet HTTP and the calendar ICS-write hook.
 *
 * Idempotent on room id: existing ownerPrincipal / createdBy are kept. A writer
 * who holds the reservation ({@see self::mayUpdate()}) sets its expiresAt
 * clock. Anyone else (a calendar event that carries a pasted link) can only
 * move it to a later finite clock: never earlier, so it cannot be swept early,
 * and never to null, so it cannot be made to never expire.
 */
final class MeetReservationService
{
    public const ROOM_ID_PATTERN = '/^[A-Za-z0-9_-]{4,64}$/';

    public const OWNER_PRINCIPAL_PATTERN = '/^(?:u:[A-Za-z0-9._-]+|groups\/[a-z0-9_-]+)$/';

    public function __construct(
        private readonly GroupMembershipResolver $groups,
        private readonly CalendarRepository $calendars,
        private readonly MeetChannelJoinPolicy $channelJoinPolicy,
        private readonly ChatChannelRepository $channels,
        private readonly CalendarPrincipalAddresses $addresses,
        private readonly CalendarMeetLinkHref $meetHrefs,
        private readonly CalendarObjectFacts $facts,
        private readonly EventDispatch $eventDispatch = new EventDispatch([]),
    ) {}

    public function actorPrincipal(string $username): string
    {
        return 'u:'.$username;
    }

    public function find(string $room): ?MeetReservation
    {
        $row = MeetReservation::query()->find($room);

        return $row instanceof MeetReservation ? $row : null;
    }

    public function require(string $room): MeetReservation
    {
        $row = $this->find($room);
        if ($row instanceof MeetReservation) {
            return $row;
        }

        throw new RealtimeApiException(404, 'not_found', 'Meeting room is not reserved.');
    }

    public function reserve(
        string $room,
        string $ownerPrincipal,
        string $createdBy,
        ?DateTimeInterface $expiresAt,
    ): MeetReservation {
        $createdBy = $this->normalizeActor($createdBy);
        $existing = $this->find($room);
        if ($existing instanceof MeetReservation) {
            if ($this->mayUpdate($existing, $ownerPrincipal, $createdBy) || $this->extendsClock($existing, $expiresAt)) {
                $existing->expires_at = $expiresAt === null ? null : Carbon::instance($expiresAt);
                $existing->save();
            }

            return $existing;
        }

        return MeetReservation::query()->create([
            'id' => $room,
            'owner_principal' => $ownerPrincipal,
            'created_by' => $createdBy,
            'expires_at' => $expiresAt,
        ]);
    }

    public function patchExpiresAt(string $room, ?DateTimeInterface $expiresAt): void
    {
        $existing = $this->find($room);
        if (! $existing instanceof MeetReservation) {
            return;
        }

        $existing->expires_at = $expiresAt === null ? null : Carbon::instance($expiresAt);
        $existing->save();
    }

    /**
     * Whether a reserve for this owner principal, written by this actor, may
     * change an existing reservation: the same owner principal (a write to
     * that owner's calendar), its creator, or someone who may manage it.
     *
     * The owner-principal branch is for the calendar ICS-write hook. The HTTP
     * POST path checks {@see self::canManage()} first, like PATCH.
     */
    public function mayUpdate(MeetReservation $row, string $ownerPrincipal, string $createdBy): bool
    {
        $createdBy = $this->normalizeActor($createdBy);
        if ($row->owner_principal === $ownerPrincipal || $row->created_by === $createdBy) {
            return true;
        }
        if (! str_starts_with($createdBy, 'u:')) {
            return false;
        }

        return $this->canManage($this->usernameFromActorPrincipal($createdBy), $row);
    }

    /**
     * Whether a reserve by someone who does not hold the row may still move its
     * clock: only to a later finite time. Never earlier, and never to null, so
     * only a holder can make a reservation never expire.
     */
    private function extendsClock(MeetReservation $row, ?DateTimeInterface $expiresAt): bool
    {
        if ($row->expires_at === null || $expiresAt === null) {
            return false;
        }

        return $row->expires_at->lessThan($expiresAt);
    }

    public function canClaimOwnerPrincipal(string $username, string $ownerPrincipal): bool
    {
        if ($username === '') {
            return false;
        }
        if ($ownerPrincipal === $this->actorPrincipal($username)) {
            return true;
        }
        if (! str_starts_with($ownerPrincipal, 'groups/')) {
            return false;
        }
        $groupSlug = substr($ownerPrincipal, strlen('groups/'));
        if ($groupSlug === '') {
            return false;
        }

        return $this->calendars->userMayWriteEventsOwnedBy(
            $username,
            AdminConstants::GROUP_PREFIX.$groupSlug,
        );
    }

    public function canManage(?string $username, MeetReservation $row): bool
    {
        if ($username === null || $username === '') {
            return false;
        }
        $actor = $this->actorPrincipal($username);
        if ($row->created_by === $actor || $row->owner_principal === $actor) {
            return true;
        }

        return $this->isOwnerPrincipalMember($username, (string) $row->owner_principal);
    }

    private function isOwnerPrincipalMember(string $username, string $ownerPrincipal): bool
    {
        if (! str_starts_with($ownerPrincipal, 'groups/')) {
            return false;
        }
        $groupUri = AdminConstants::GROUP_PREFIX.substr($ownerPrincipal, strlen('groups/'));

        return in_array('principals/'.$username, $this->groups->memberPrincipalUris($groupUri), true);
    }

    public function adHocExpiresAt(DateTimeInterface $start): Carbon
    {
        return Carbon::instance($start)->copy()->addDays(30);
    }

    public function markActivated(string $room, ?string $actorUsername = null): void
    {
        $row = $this->find($room);
        if (! $row instanceof MeetReservation || $row->activated_at !== null) {
            return;
        }
        $row->activated_at = Carbon::now();
        $row->save();

        $actor = $actorUsername ?? $this->usernameFromActorPrincipal((string) $row->created_by);
        if ($actor === '') {
            $actor = 'system';
        }
        $events = $this->meetEvents($room);
        $recipients = $this->startedRecipients($room, $row, $events);
        if ($recipients === []) {
            return;
        }
        $channel = $this->channelJoinPolicy->resolveChannelForRoom($room);
        $this->eventDispatch->fireMutation(
            $actor,
            'meet',
            MeetStartedNotify::ACTION,
            'meet/'.$room,
            [
                ...MeetStartedNotify::eventData(
                    MeetStartedNotify::actorLabel($actor),
                    $room,
                    $recipients,
                    $channel?->channelUri,
                    $channel !== null ? ($channel->isDm ? 'dm' : 'channel') : null,
                    $actor,
                    $this->reservationUids($events),
                ),
                ...($channel !== null && ! $channel->isDm
                    ? app(NotificationProjects::class)->scopeForChannelUri($channel->channelUri)
                    : NotificationProjects::NO_SCOPE),
                'roomName' => $this->roomName($room, $channel),
            ],
        );
    }

    /**
     * @param  Collection<int, CalendarObject>  $events
     * @return list<string>
     */
    private function startedRecipients(string $room, MeetReservation $row, Collection $events): array
    {
        $out = [];
        $channel = $this->channelJoinPolicy->resolveChannelForRoom($room);
        if ($channel !== null) {
            $instance = $this->channels->findAccessibleChannel(
                $this->usernameFromActorPrincipal((string) $row->created_by) ?: 'system',
                $channel->channelUri,
            );
            // Prefer owner-side instance lookup for roster.
            if ($instance === null) {
                $owner = $this->usernameFromOwnerPrincipal((string) $row->owner_principal);
                if ($owner !== '') {
                    $instance = $this->channels->findAccessibleChannel($owner, $channel->channelUri);
                }
            }
            if ($instance !== null) {
                foreach ($this->channels->rosterUsernames($instance, null, true) as $username) {
                    $out[strtolower($username)] = strtolower($username);
                }
            }
        }

        $owner = $this->usernameFromOwnerPrincipal((string) $row->owner_principal);
        if ($owner !== '') {
            $out[$owner] = $owner;
        }
        $createdBy = $this->usernameFromActorPrincipal((string) $row->created_by);
        if ($createdBy !== '') {
            $out[$createdBy] = $createdBy;
        }

        foreach ($this->calendarAttendeeUsernames($room, $events) as $username) {
            $out[$username] = $username;
        }

        return array_values($out);
    }

    /**
     * The calendar objects whose conference link may be this room (one fact
     * lookup, at most 50), read once for the attendees and the uid.
     *
     * @return Collection<int, CalendarObject>
     */
    private function meetEvents(string $room): Collection
    {
        $needle = strtolower(trim($room));
        if ($needle === '') {
            return new Collection;
        }

        $this->facts->refresh();

        return CalendarObject::query()
            ->where('componenttype', 'VEVENT')
            ->whereIn('id', $this->facts->objectIds(CalendarObjectFacts::MEET_ROOM, $needle))
            ->limit(50)
            ->get(['uid', 'calendardata']);
    }

    /**
     * The uids of the events that link this room, which a meet.started row
     * keeps so an attendee off the channel roster can still read it (#3034).
     * A room linked from several events keeps every uid.
     *
     * @param  Collection<int, CalendarObject>  $events
     * @return list<string>
     */
    private function reservationUids(Collection $events): array
    {
        $uids = [];
        foreach ($events as $event) {
            $uid = $event->uid;
            if (is_string($uid) && $uid !== '') {
                $uids[$uid] = $uid;
            }
        }

        return array_values($uids);
    }

    /**
     * Internal WGW principals on VEVENTs whose conference href matches this room.
     * External mailto attendees (no principal) are skipped.
     *
     * @param  Collection<int, CalendarObject>  $rows
     * @return list<string>
     */
    private function calendarAttendeeUsernames(string $room, Collection $rows): array
    {
        $needle = strtolower(trim($room));
        if ($needle === '') {
            return [];
        }

        $out = [];
        foreach ($rows as $row) {
            $raw = is_string($row->calendardata) ? $row->calendardata : (string) $row->calendardata;
            if ($raw === '') {
                continue;
            }
            try {
                $parsed = Reader::read($raw);
            } catch (\Throwable) {
                continue;
            }
            foreach ($parsed->select('VEVENT') as $vevent) {
                if (! $vevent instanceof VEvent) {
                    continue;
                }
                $href = LocationConversionSupport::conferenceHrefFromVEvent($vevent);
                if ($href === null || $this->meetHrefs->parseWgwRoom($href) !== $needle) {
                    continue;
                }
                if (! isset($vevent->ATTENDEE)) {
                    continue;
                }
                foreach ($vevent->ATTENDEE as $attendee) {
                    $mailto = trim((string) $attendee);
                    if ($mailto === '') {
                        continue;
                    }
                    $principal = $this->addresses->principalForMailto($mailto);
                    if ($principal === null) {
                        continue;
                    }
                    $uri = (string) $principal->uri;
                    if (! str_starts_with($uri, 'principals/') || str_starts_with($uri, AdminConstants::GROUP_PREFIX)) {
                        continue;
                    }
                    $username = strtolower(substr($uri, strlen('principals/')));
                    if ($username !== '' && ! str_contains($username, '/')) {
                        $out[$username] = $username;
                    }
                }
            }
        }

        return array_values($out);
    }

    /** The channel's name, which is what people call the room; null for a room in no channel. */
    private function roomName(string $room, ?MeetChannelRoom $channel): ?string
    {
        if ($channel === null || $channel->isDm) {
            return null;
        }
        $name = CalendarInstance::query()->where('calendarid', $channel->calendarId)->value('displayname');
        $name = is_string($name) ? trim($name) : '';

        return $name !== '' && $name !== $room ? $name : null;
    }

    private function usernameFromActorPrincipal(string $createdBy): string
    {
        $trimmed = trim($createdBy);
        if (str_starts_with($trimmed, 'u:')) {
            return strtolower(substr($trimmed, 2));
        }
        if (str_starts_with($trimmed, 'principals/')) {
            $rest = substr($trimmed, strlen('principals/'));
            if ($rest !== '' && ! str_contains($rest, '/')) {
                return strtolower($rest);
            }
        }

        return strtolower($trimmed);
    }

    private function usernameFromOwnerPrincipal(string $ownerPrincipal): string
    {
        $trimmed = trim($ownerPrincipal);
        if (str_starts_with($trimmed, 'u:')) {
            return strtolower(substr($trimmed, 2));
        }

        return '';
    }

    public function sweepExpiredNeverActivated(): int
    {
        return MeetReservation::query()
            ->whereNull('activated_at')
            ->whereNotNull('expires_at')
            ->where('expires_at', '<', Carbon::now())
            ->delete();
    }

    private function normalizeActor(string $createdBy): string
    {
        $trimmed = trim($createdBy);
        if ($trimmed === '') {
            return $trimmed;
        }
        if (str_starts_with($trimmed, 'u:') || str_starts_with($trimmed, 'groups/')) {
            return $trimmed;
        }

        return 'u:'.$trimmed;
    }
}
