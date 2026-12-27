<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Dav\Storage\DavPayloadCodec;
use App\Models\CalendarObject;
use App\Services\Calendars\Conversion\LocationConversionSupport;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;
use Sabre\VObject\Component;
use Sabre\VObject\Component\VCalendar;
use Sabre\VObject\Component\VEvent;
use Sabre\VObject\Reader;

/**
 * What other features look up in a calendar object, so they never search
 * its raw `calendardata` (#3036): that it has an alarm, the Meet room it
 * links to, and the UID of each component.
 *
 * Values are stored as SHA-256 hashes: the index answers "which objects
 * have X" without holding a readable copy of the calendar data. Rows are
 * keyed by the etag they were read from. Every CalDAV write changes the
 * etag, whichever code path made it, so `refresh()` finds the objects
 * written since and reads them again. Readers call it for the scope they
 * query before they look anything up.
 */
final class CalendarObjectFacts
{
    public const ALARM = 'alarm';

    public const MEET_ROOM = 'meet_room';

    public const UID = 'uid';

    /** Objects read per query; keeps memory flat on large calendars. */
    private const BATCH = 200;

    public function __construct(
        private readonly CalendarMeetLinkHref $meetHrefs,
    ) {}

    /**
     * Reads every object in the scope whose facts are missing or older than
     * its etag, in batches, so a reader never queries a partial index.
     *
     * @return int how many objects were read
     */
    public function refresh(?int $calendarId = null): int
    {
        $done = 0;
        while (true) {
            $stale = $this->db()->table('calendarobjects as o')
                ->leftJoin('calendarobject_fact_state as s', 's.calendarobject_id', '=', 'o.id')
                ->where(static function (Builder $query): void {
                    $query->whereNull('s.calendarobject_id')
                        ->orWhereRaw("s.etag != COALESCE(o.etag, '')");
                })
                ->when($calendarId !== null, static fn (Builder $query) => $query->where('o.calendarid', $calendarId))
                ->orderBy('o.id')
                ->limit(self::BATCH)
                ->pluck('o.id')
                ->map(static fn ($id): int => (int) $id)
                ->all();
            if ($stale === []) {
                break;
            }
            $this->read(array_values($stale));
            $done += count($stale);
        }

        return $done;
    }

    /**
     * The ids of objects with this fact, as a query on `calendarobject_id`.
     * Join or `whereIn` it; it holds no row for a deleted object once
     * `prune()` ran, and a reader that joins `calendarobjects` never sees one.
     */
    public function objectIds(string $kind, string $value = ''): Builder
    {
        return $this->db()->table('calendarobject_facts')
            ->select('calendarobject_id')
            ->distinct()
            ->where('kind', $kind)
            ->where('value_hash', self::hash($value));
    }

    /**
     * Deletes the facts of objects that no longer exist.
     *
     * @return int how many objects' facts were removed
     */
    public function prune(): int
    {
        $db = $this->db();
        $gone = static fn (Builder $query) => $query->whereNotExists(
            static fn (Builder $exists) => $exists->from('calendarobjects')->whereColumn('calendarobjects.id', 'calendarobject_fact_state.calendarobject_id'),
        );
        $ids = $gone($db->table('calendarobject_fact_state'))->pluck('calendarobject_id')->all();
        foreach (array_chunk($ids, self::BATCH) as $chunk) {
            $db->transaction(static function () use ($db, $chunk): void {
                $db->table('calendarobject_facts')->whereIn('calendarobject_id', $chunk)->delete();
                $db->table('calendarobject_fact_state')->whereIn('calendarobject_id', $chunk)->delete();
            }, 3);
        }

        return count($ids);
    }

    /**
     * @return list<array{0: string, 1: string}> [kind, value] pairs, without duplicates
     */
    public function extract(string $raw): array
    {
        if (trim($raw) === '') {
            return [];
        }
        try {
            $calendar = Reader::read($raw);
        } catch (\Throwable) {
            return [];
        }
        if (! $calendar instanceof VCalendar) {
            return [];
        }

        $facts = [];
        foreach ($calendar->getComponents() as $component) {
            if (! $component instanceof Component || ! in_array($component->name, ['VEVENT', 'VTODO', 'VJOURNAL'], true)) {
                continue;
            }
            $uid = isset($component->UID) ? trim((string) $component->UID) : '';
            if ($uid !== '') {
                $facts[self::UID."\0".$uid] = [self::UID, $uid];
            }
            if ($component->name !== 'VJOURNAL' && $component->select('VALARM') !== []) {
                $facts[self::ALARM."\0"] = [self::ALARM, ''];
            }
            if ($component instanceof VEvent) {
                $href = LocationConversionSupport::conferenceHrefFromVEvent($component);
                $room = $href !== null ? $this->meetHrefs->roomCode($href) : null;
                if ($room !== null) {
                    $facts[self::MEET_ROOM."\0".$room] = [self::MEET_ROOM, $room];
                }
            }
        }

        return array_values($facts);
    }

    public static function hash(string $value): string
    {
        return hash('sha256', $value);
    }

    /**
     * @param  list<int>  $ids
     */
    private function read(array $ids): void
    {
        $db = $this->db();
        // Raw rows, decoded through the storage seam (#3037): index upkeep
        // hydrates no models, so it fires no model events.
        $codec = app(DavPayloadCodec::class);
        $rows = CalendarObject::query()->toBase()->whereIn('id', $ids)->get(['id', 'etag', 'calendardata']);
        $facts = [];
        $parsed = [];
        foreach ($rows as $row) {
            $id = (int) $row->id;
            $raw = (string) $codec->load(is_string($row->calendardata) ? $row->calendardata : null);
            $facts[$id] = [];
            foreach ($this->extract($raw) as [$kind, $value]) {
                // Keyed, so a UID repeated by a recurrence override is one fact.
                $hash = self::hash($value);
                $facts[$id][$kind.':'.$hash] = ['calendarobject_id' => $id, 'kind' => $kind, 'value_hash' => $hash];
            }
            $parsed[$id] = is_string($row->etag) ? $row->etag : '';
        }
        if ($parsed === []) {
            return;
        }

        // Retried: on MySQL two refreshes of the same new rows can
        // deadlock on gap locks.
        $db->transaction(static function () use ($db, $facts, $parsed): void {
            // Only objects still at the etag that was parsed: one written
            // since stays stale for the next refresh, so an older fact set
            // never lands under a newer etag.
            $current = $db->table('calendarobjects')->whereIn('id', array_keys($parsed))->pluck('etag', 'id');
            $ids = array_values(array_filter(
                array_keys($parsed),
                static fn (int $id): bool => $current->has($id) && (is_string($current[$id]) ? $current[$id] : '') === $parsed[$id],
            ));
            if ($ids === []) {
                return;
            }
            $db->table('calendarobject_facts')->whereIn('calendarobject_id', $ids)->delete();
            $rows = array_merge(...array_map(static fn (int $id): array => array_values($facts[$id]), $ids));
            foreach (array_chunk($rows, self::BATCH) as $chunk) {
                // Ignore: an overlapping refresh may have written the same fact.
                $db->table('calendarobject_facts')->insertOrIgnore($chunk);
            }
            $states = array_map(static fn (int $id): array => ['calendarobject_id' => $id, 'etag' => $parsed[$id]], $ids);
            // Upsert: two readers may refresh the same object at once.
            $db->table('calendarobject_fact_state')->upsert($states, ['calendarobject_id'], ['etag']);
        }, 3);
    }

    private function db(): Connection
    {
        return DB::connection('wgw');
    }
}
