<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarObject;
use App\Services\VObject\VObjectPayloadGuard;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * What Task/query filters and sorts on, stored per task (#3304), so a query
 * page reads small rows instead of parsing every VTODO of every list.
 *
 * Each row holds the values of one task as {@see JmapTaskQuery} reads them
 * (the JMAP shape of {@see JmapTaskMapper::fromRest()}), read once per etag
 * through the same mapper as Task/get. Rows do not depend on the viewer or
 * on the list id a viewer sees: the query adds `taskListIds`. They hold no
 * title or description, so a `title` or `text` filter still reads the tasks.
 *
 * Every CalDAV write changes the etag, whichever code path made it, so
 * `refresh()` finds the objects written since and reads them again.
 */
final class TaskQueryIndex
{
    /** Objects read per query; keeps memory flat on large lists. */
    private const BATCH = 200;

    /** Rows written per insert. */
    private const INSERT_CHUNK = 200;

    public function __construct(
        private readonly TaskMapper $mapper,
    ) {}

    /**
     * The tasks of one calendar as Task/query reads them, in the order the
     * full list has them: by object uri, then by component.
     *
     * @return list<array{task: array<string, mixed>, etag: string|null}>
     */
    public function tasks(int $calendarId): array
    {
        $this->refresh($calendarId);

        $rows = $this->db()->table('task_query_rows as r')
            ->join('calendarobjects as o', 'o.id', '=', 'r.calendarobject_id')
            ->where('o.calendarid', $calendarId)
            ->where('o.componenttype', 'VTODO')
            ->orderBy('o.uri')
            ->orderBy('r.position')
            ->get([
                'o.etag as object_etag', 'r.task_id', 'r.uid', 'r.progress', 'r.percent_complete', 'r.due',
                'r.start', 'r.time_zone', 'r.sort_order', 'r.priority', 'r.created', 'r.updated',
            ]);

        $tasks = [];
        foreach ($rows as $row) {
            $tasks[] = [
                'task' => [
                    'id' => (string) $row->task_id,
                    'uid' => self::text($row->uid),
                    'progress' => self::text($row->progress),
                    'percentComplete' => self::integer($row->percent_complete),
                    'due' => self::text($row->due),
                    'start' => self::text($row->start),
                    'timeZone' => self::text($row->time_zone),
                    'sortOrder' => self::integer($row->sort_order),
                    'priority' => self::integer($row->priority),
                    'created' => self::text($row->created),
                    'updated' => self::text($row->updated),
                ],
                'etag' => is_string($row->object_etag) ? $row->object_etag : null,
            ];
        }

        return $tasks;
    }

    /**
     * Reads every VTODO object of the calendar (null: of every calendar)
     * whose rows are missing or older than its etag, in batches, so a query
     * never reads a partial index.
     *
     * @return int how many objects were read
     */
    public function refresh(?int $calendarId = null): int
    {
        $done = 0;
        while (true) {
            $stale = $this->db()->table('calendarobjects as o')
                ->leftJoin('task_query_state as s', 's.calendarobject_id', '=', 'o.id')
                ->when($calendarId !== null, static fn (Builder $query) => $query->where('o.calendarid', $calendarId))
                ->where('o.componenttype', 'VTODO')
                ->where(static function (Builder $query): void {
                    $query->whereNull('s.calendarobject_id')
                        ->orWhereRaw("s.etag != COALESCE(o.etag, '')");
                })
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
     * Deletes the rows of objects that no longer exist.
     *
     * @return int how many objects' rows were removed
     */
    public function prune(): int
    {
        $db = $this->db();
        $ids = $db->table('task_query_state')
            ->whereNotExists(static fn (Builder $exists) => $exists->from('calendarobjects')->whereColumn('calendarobjects.id', 'task_query_state.calendarobject_id'))
            ->pluck('calendarobject_id')
            ->all();
        foreach (array_chunk($ids, self::BATCH) as $chunk) {
            $db->transaction(static function () use ($db, $chunk): void {
                $db->table('task_query_rows')->whereIn('calendarobject_id', $chunk)->delete();
                $db->table('task_query_state')->whereIn('calendarobject_id', $chunk)->delete();
            }, 3);
        }

        return count($ids);
    }

    /**
     * @param  list<int>  $ids
     */
    private function read(array $ids): void
    {
        $objects = CalendarObject::query()
            ->whereIn('id', $ids)
            ->get(['id', 'uri', 'calendarid', 'etag', 'lastmodified', 'calendardata']);
        $rows = [];
        $parsed = [];
        foreach ($objects as $object) {
            $id = (int) $object->id;
            $rows[$id] = [];
            foreach ($this->queryTasks($object) as $position => $task) {
                $rows[$id][] = ['calendarobject_id' => $id, 'position' => $position] + self::columns($task);
            }
            $parsed[$id] = is_string($object->etag) ? $object->etag : '';
        }
        if ($parsed === []) {
            return;
        }

        $db = $this->db();
        // Retried: on MySQL two refreshes of the same new rows can deadlock on gap locks.
        $db->transaction(static function () use ($db, $rows, $parsed): void {
            // Only objects still at the etag that was parsed: one written
            // since stays stale for the next refresh, so older rows never
            // land under a newer etag.
            $current = $db->table('calendarobjects')->whereIn('id', array_keys($parsed))->pluck('etag', 'id');
            $ids = array_values(array_filter(
                array_keys($parsed),
                static fn (int $id): bool => $current->has($id) && (is_string($current[$id]) ? $current[$id] : '') === $parsed[$id],
            ));
            if ($ids === []) {
                return;
            }
            $db->table('task_query_rows')->whereIn('calendarobject_id', $ids)->delete();
            $fresh = array_merge(...array_map(static fn (int $id): array => $rows[$id], $ids));
            foreach (array_chunk($fresh, self::INSERT_CHUNK) as $chunk) {
                // Ignore: an overlapping refresh may have written the same row.
                $db->table('task_query_rows')->insertOrIgnore($chunk);
            }
            $states = array_map(static fn (int $id): array => ['calendarobject_id' => $id, 'etag' => $parsed[$id]], $ids);
            // Upsert: two readers may refresh the same object at once.
            $db->table('task_query_state')->upsert($states, ['calendarobject_id'], ['etag']);
        }, 3);
    }

    /**
     * The tasks of one object in the JMAP shape, as the full list maps them;
     * none when the object is over the payload bounds (the list skips it too).
     *
     * @return list<array<string, mixed>>
     */
    private function queryTasks(CalendarObject $object): array
    {
        try {
            // The list id is the viewer's; the stored columns never read it.
            $tasks = $this->mapper->toUnresolvedTasks($object, '');
        } catch (ApiHttpException $e) {
            if (VObjectPayloadGuard::isPayloadBoundError($e)) {
                return [];
            }
            throw $e;
        }

        return array_map(JmapTaskMapper::fromRest(...), $tasks);
    }

    /**
     * The stored columns of one JMAP task. A value of another type than the
     * query compares is stored as null: the query reads it as unset either way.
     *
     * @param  array<string, mixed>  $task
     * @return array<string, int|string|null>
     */
    private static function columns(array $task): array
    {
        return [
            'task_id' => (string) ($task['id'] ?? ''),
            'uid' => self::text($task['uid'] ?? null),
            'progress' => self::text($task['progress'] ?? null),
            'percent_complete' => self::strictInteger($task['percentComplete'] ?? null),
            'due' => self::text($task['due'] ?? null),
            'start' => self::text($task['start'] ?? null),
            'time_zone' => self::text($task['timeZone'] ?? null),
            'sort_order' => self::strictInteger($task['sortOrder'] ?? null),
            'priority' => self::strictInteger($task['priority'] ?? null),
            'created' => self::text($task['created'] ?? null),
            'updated' => self::text($task['updated'] ?? null),
        ];
    }

    private function db(): Connection
    {
        return DB::connection('wgw');
    }

    private static function text(mixed $value): ?string
    {
        return is_string($value) ? $value : null;
    }

    private static function strictInteger(mixed $value): ?int
    {
        return is_int($value) ? $value : null;
    }

    /** An integer column as read back. */
    private static function integer(mixed $value): ?int
    {
        if (is_int($value)) {
            return $value;
        }

        // Some drivers return integer columns as numeric strings.
        return is_string($value) && preg_match('/^-?\d+$/', $value) === 1 ? (int) $value : null;
    }
}
