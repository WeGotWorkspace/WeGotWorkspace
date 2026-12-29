<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Services\Calendars\CalendarObjectFacts;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * When each calendar object with an alarm next needs a look from the
 * reminder scan (#3068): `calendarobject_alarm_checks` holds the time of its
 * next alarm and the etag that time was worked out from. An object with no
 * row, or written since, is read again whatever its time.
 */
final class AlarmChecks
{
    public function __construct(
        private readonly CalendarObjectFacts $facts,
    ) {}

    /**
     * Alarmed objects to read, in id order after `$afterId`: those written
     * since their last read and, when `$dueBy` is given, those whose next
     * alarm is at or before it.
     *
     * @return list<int>
     */
    public function toRead(?int $dueBy, int $afterId, int $limit): array
    {
        return array_values($this->db()->table('calendarobjects as o')
            ->leftJoin('calendarobject_alarm_checks as c', 'c.calendarobject_id', '=', 'o.id')
            ->whereIn('o.componenttype', ['VEVENT', 'VTODO'])
            ->whereIn('o.id', $this->facts->objectIds(CalendarObjectFacts::ALARM))
            ->where('o.id', '>', $afterId)
            ->where(static function (Builder $query) use ($dueBy): void {
                $query->whereNull('c.calendarobject_id')
                    ->orWhereRaw("c.etag != COALESCE(o.etag, '')");
                if ($dueBy !== null) {
                    $query->orWhere('c.next_check_at', '<=', $dueBy);
                }
            })
            ->orderBy('o.id')
            ->limit($limit)
            ->pluck('o.id')
            ->map(static fn ($id): int => (int) $id)
            ->all());
    }

    /**
     * @param  ?int  $nextAt  Unix time of the next alarm, null when none is left
     */
    public function record(int $objectId, string $etag, ?int $nextAt): void
    {
        $this->db()->table('calendarobject_alarm_checks')->upsert(
            [['calendarobject_id' => $objectId, 'etag' => $etag, 'next_check_at' => $nextAt]],
            ['calendarobject_id'],
            ['etag', 'next_check_at'],
        );
    }

    /**
     * Deletes the rows of objects that no longer exist.
     *
     * @return int how many rows were removed
     */
    public function prune(): int
    {
        return $this->db()->table('calendarobject_alarm_checks')
            ->whereNotExists(static fn (Builder $exists) => $exists->from('calendarobjects')
                ->whereColumn('calendarobjects.id', 'calendarobject_alarm_checks.calendarobject_id'))
            ->delete();
    }

    private function db(): Connection
    {
        return DB::connection('wgw');
    }
}
