<?php

declare(strict_types=1);

namespace App\Dav\Server;

use App\Models\CalendarCollectionMeta;
use App\Services\Calendars\CollectionKind;
use Sabre\CalDAV\Notifications\Collection as NotificationsCollection;
use Sabre\CalDAV\Schedule\Inbox;
use Sabre\CalDAV\Schedule\Outbox;
use Sabre\DAV\INode;

/**
 * Which kind a CalDAV home child is: an event calendar, a task list or a notebook (#2511).
 * The kind is stored per calendar id ({@see CalendarCollectionMeta}); a collection with no
 * stored kind (an external subscription, say) counts as an event calendar. The inbox,
 * outbox and notification collections belong to Calendar, because scheduling is events.
 */
final class CalendarKinds
{
    /** @var array<int, string> */
    private array $kindById = [];

    /**
     * @param  list<INode>  $nodes
     */
    public function warm(array $nodes): void
    {
        $ids = [];
        foreach ($nodes as $node) {
            $id = self::calendarId($node);
            if ($id !== null && ! isset($this->kindById[$id])) {
                $ids[] = $id;
            }
        }
        if ($ids === []) {
            return;
        }
        $found = CalendarCollectionMeta::query()->whereIn('calendarid', $ids)->pluck('kind', 'calendarid')->all();
        foreach ($ids as $id) {
            $this->kindById[$id] = (string) ($found[$id] ?? CollectionKind::EventCalendar->value);
        }
    }

    /**
     * The kind of a home child, or null for a node that is not a collection of calendar data
     * (the scheduling nodes, which {@see self::isScheduling()} names).
     */
    public function kindOf(INode $node): ?string
    {
        $id = self::calendarId($node);
        if ($id === null) {
            return null;
        }
        if (! isset($this->kindById[$id])) {
            $this->warm([$node]);
        }

        return $this->kindById[$id];
    }

    public static function isScheduling(INode $node): bool
    {
        return $node instanceof Inbox || $node instanceof Outbox || $node instanceof NotificationsCollection;
    }

    private static function calendarId(INode $node): ?int
    {
        if (! method_exists($node, 'calendarId')) {
            return null;
        }
        $id = $node->calendarId();

        return is_int($id) ? $id : null;
    }
}
