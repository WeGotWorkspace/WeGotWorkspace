<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Models\CalendarInstance;
use App\Models\SchedulingObject;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\Snapshots\JmapSnapshotChanges;
use Sabre\DAV\Sharing\Plugin as SharingPlugin;

/**
 * The scheduling inbox as the JMAP type `CalendarSchedulingNotification` (#3228).
 *
 * The state is cheap, so the push stream can read it every round: a hash over the
 * user's RFC 6638 inbox rows (uri and etag) and the sync tokens of the user's own
 * and Team event calendars. An answer to an invitation lands in the user's copy of
 * the event, which only those calendars hold (scheduling.md), so their tokens carry
 * it; a calendar someone else shares with the user never does, and a write there
 * does not ring the inbox. The hash holds no uid, name or address.
 */
final class CalendarSchedulingInbox
{
    public const TYPE = 'CalendarSchedulingNotification';

    public function __construct(
        private readonly CalendarSchedulingNotificationService $notifications,
        private readonly CalendarRepository $calendars,
    ) {}

    /**
     * The inbox now, in server order, and its state. The state is read first: an
     * invitation that lands between the two reads then rings the next push round
     * instead of hiding behind a state that already counts it. Reading the list drops
     * cancelled and duplicate invitations, as the REST list did; that moves the state
     * too, and the extra ring's /changes diffs against the list remembered here.
     *
     * @return array{state: string, list: list<array<string, mixed>>}
     */
    public function read(string $username): array
    {
        $state = $this->state($username, $this->calendars->accessibleVeventInstances($username));
        $list = array_map(self::present(...), $this->notifications->list($username)['list']);
        JmapSnapshotChanges::remember(self::TYPE, $username, $state, $list);

        return ['state' => $state, 'list' => $list];
    }

    /**
     * @param  iterable<CalendarInstance>  $eventCalendars  the event calendars the user can see
     */
    public function state(string $username, iterable $eventCalendars): string
    {
        $rows = SchedulingObject::query()
            ->where('principaluri', 'principals/'.$username)
            ->orderBy('id')
            ->get(['uri', 'etag'])
            ->map(static fn (SchedulingObject $row): string => $row->uri.'='.$row->etag)
            ->implode(',');
        $copies = [];
        foreach ($eventCalendars as $instance) {
            if (! in_array((int) $instance->access, [SharingPlugin::ACCESS_READ, SharingPlugin::ACCESS_READWRITE], true)) {
                $copies[] = $instance;
            }
        }
        $calendars = JmapAccountStateCodec::compose($this->calendars->syncTokensFor($copies));

        return JmapSnapshotChanges::stateOf('i', $rows.'|'.$calendars);
    }

    /**
     * One notification on the wire: the shape the REST resource had.
     *
     * @param  array<string, mixed>  $notification
     * @return array<string, mixed>
     */
    public static function present(array $notification): array
    {
        return [
            'id' => (string) $notification['id'],
            'uid' => $notification['uid'],
            'method' => $notification['method'],
            'title' => $notification['title'],
            'organizerEmail' => $notification['organizerEmail'],
            'organizerName' => $notification['organizerName'] ?? null,
            'start' => $notification['start'] ?? null,
            'end' => $notification['end'] ?? null,
            'allDay' => (bool) ($notification['allDay'] ?? false),
            'location' => $notification['location'] ?? null,
            'url' => $notification['url'] ?? null,
            'recurring' => (bool) ($notification['recurring'] ?? false),
            'participationStatus' => $notification['participationStatus'],
            'eventId' => $notification['eventId'] ?? null,
            'etag' => $notification['etag'] ?? '',
        ];
    }
}
