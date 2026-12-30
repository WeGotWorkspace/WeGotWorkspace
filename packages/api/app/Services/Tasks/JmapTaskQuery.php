<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Services\Jmap\JmapMethodException;

/**
 * Task/query filters and sorts (#3170 spec decision 7, draft-ietf-jmap-tasks-07 §4.8).
 *
 * Filters (all given conditions must hold): `inTaskList`, `uid`, `progress`,
 * `title` and `text` (case-insensitive substring; `text` also searches the
 * description), `after` (the task ends after it: `due`, else `start`) and
 * `before` (the task starts before it: `start`, else `due`). A task without
 * either date never matches `after` or `before`. A LocalDateTime is read in
 * the task's `timeZone`, else in the query's `timeZone`.
 *
 * Sorts: `id`, `uid`, `due`, `start`, `sortOrder`, `priority`, `progress`,
 * `percentComplete`, `created`, `updated`. An unset value sorts last in either
 * direction; ties end on `id`, so the order is stable.
 */
final class JmapTaskQuery
{
    public const FILTERS = ['inTaskList', 'uid', 'progress', 'title', 'text', 'after', 'before'];

    public const SORTS = ['id', 'uid', 'due', 'start', 'sortOrder', 'priority', 'progress', 'percentComplete', 'created', 'updated'];

    /**
     * @param  array<string, mixed>  $filter  a FilterCondition, checked against {@see self::FILTERS}
     * @param  list<array{property: string, isAscending: bool}>  $sort
     */
    public function __construct(
        private readonly array $filter,
        private readonly array $sort,
        private readonly \DateTimeZone $timeZone,
    ) {}

    /**
     * @param  array<string, mixed>  $args  the Task/query arguments
     * @param  array<string, mixed>  $filter  the FilterCondition, already checked against {@see self::FILTERS}
     */
    public static function fromArgs(array $args, array $filter): self
    {
        foreach (['uid', 'progress', 'title', 'text', 'after', 'before', 'inTaskList'] as $key) {
            if (array_key_exists($key, $filter) && ! is_string($filter[$key])) {
                throw new JmapMethodException('invalidArguments', "filter.$key must be a string.");
            }
        }
        foreach (['after', 'before'] as $key) {
            if (isset($filter[$key]) && self::instant($filter[$key], new \DateTimeZone('UTC')) === null) {
                throw new JmapMethodException('invalidArguments', "filter.$key is not a date-time.");
            }
        }

        $timeZone = $args['timeZone'] ?? 'Etc/UTC';
        try {
            $zone = new \DateTimeZone(is_string($timeZone) ? $timeZone : '');
        } catch (\Exception) {
            throw new JmapMethodException('invalidArguments', 'timeZone must be an IANA time zone name.');
        }

        return new self($filter, self::comparators($args['sort'] ?? []), $zone);
    }

    /**
     * Whether a filter reads the task's text (`title`, `text`), which the
     * stored query index ({@see TaskQueryIndex}) does not hold.
     */
    public function readsText(): bool
    {
        return isset($this->filter['title']) || isset($this->filter['text']);
    }

    /**
     * @param  list<array<string, mixed>>  $tasks
     * @return list<string> the matching ids, in sort order
     */
    public function ids(array $tasks): array
    {
        $tasks = array_values(array_filter($tasks, $this->matches(...)));
        usort($tasks, $this->compare(...));

        return array_map(static fn (array $task): string => (string) $task['id'], $tasks);
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function matches(array $task): bool
    {
        $f = $this->filter;
        if (isset($f['inTaskList']) && ($task['taskListIds'][$f['inTaskList']] ?? false) !== true) {
            return false;
        }
        if (isset($f['uid']) && ($task['uid'] ?? null) !== $f['uid']) {
            return false;
        }
        if (isset($f['progress']) && ($task['progress'] ?? null) !== $f['progress']) {
            return false;
        }
        if (isset($f['title']) && ! self::contains((string) ($task['title'] ?? ''), $f['title'])) {
            return false;
        }
        if (isset($f['text']) && ! self::contains(($task['title'] ?? '').' '.($task['description'] ?? ''), $f['text'])) {
            return false;
        }
        if (isset($f['after'])) {
            $end = $this->taskInstant($task, $task['due'] ?? $task['start'] ?? null);
            if ($end === null || $end <= self::instant($f['after'], $this->timeZone)) {
                return false;
            }
        }
        if (isset($f['before'])) {
            $start = $this->taskInstant($task, $task['start'] ?? $task['due'] ?? null);
            if ($start === null || $start >= self::instant($f['before'], $this->timeZone)) {
                return false;
            }
        }

        return true;
    }

    /**
     * @param  array<string, mixed>  $a
     * @param  array<string, mixed>  $b
     */
    private function compare(array $a, array $b): int
    {
        foreach ($this->sort as $comparator) {
            $left = $this->sortValue($a, $comparator['property']);
            $right = $this->sortValue($b, $comparator['property']);
            if ($left === $right) {
                continue;
            }
            if ($left === null || $right === null) {
                return $left === null ? 1 : -1;
            }
            $order = $left <=> $right;

            return $comparator['isAscending'] ? $order : -$order;
        }

        return strcmp((string) $a['id'], (string) $b['id']);
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function sortValue(array $task, string $property): int|string|null
    {
        $value = $task[$property] ?? null;

        return match ($property) {
            'due', 'start' => $this->taskInstant($task, $value),
            // In the -07 order: needs-action, in-process, completed, failed, cancelled.
            'progress' => is_string($value) && in_array($value, JmapTaskMapper::PROGRESS_VALUES, true)
                ? (int) array_search($value, JmapTaskMapper::PROGRESS_VALUES, true)
                : null,
            // 0 means "no priority" (RFC 5545), and the same for "no place".
            'priority', 'sortOrder' => is_int($value) && $value > 0 ? $value : null,
            'percentComplete' => is_int($value) ? $value : null,
            default => is_string($value) && $value !== '' ? $value : null,
        };
    }

    /**
     * @param  array<string, mixed>  $task
     */
    private function taskInstant(array $task, mixed $value): ?int
    {
        if (! is_string($value) || $value === '') {
            return null;
        }
        $zone = $this->timeZone;
        if (is_string($task['timeZone'] ?? null) && $task['timeZone'] !== '') {
            try {
                $zone = new \DateTimeZone($task['timeZone']);
            } catch (\Exception) {
                // An unknown zone reads as the query's zone.
            }
        }

        return self::instant($value, $zone);
    }

    /** A UTCDate (`…Z`), LocalDateTime or date as a Unix time; a local value is read in `$zone`. */
    private static function instant(string $value, \DateTimeZone $zone): ?int
    {
        if (preg_match('/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d+)?Z?)?$/', $value) !== 1) {
            return null;
        }
        try {
            return (new \DateTimeImmutable($value, $zone))->getTimestamp();
        } catch (\Exception) {
            return null;
        }
    }

    private static function contains(string $haystack, string $needle): bool
    {
        return mb_stripos($haystack, $needle) !== false;
    }

    /**
     * @return list<array{property: string, isAscending: bool}>
     */
    private static function comparators(mixed $sort): array
    {
        if ($sort === null) {
            return [];
        }
        if (! is_array($sort) || ! array_is_list($sort)) {
            throw new JmapMethodException('invalidArguments', 'sort must be null or an array of comparators.');
        }
        $comparators = [];
        foreach ($sort as $comparator) {
            $property = is_array($comparator) ? ($comparator['property'] ?? null) : null;
            $ascending = is_array($comparator) ? ($comparator['isAscending'] ?? true) : null;
            if (! is_string($property) || ! is_bool($ascending)) {
                throw new JmapMethodException('invalidArguments', 'A comparator needs a property name and a boolean isAscending.');
            }
            if (! in_array($property, self::SORTS, true)) {
                throw new JmapMethodException('unsupportedSort', "Sorting by $property is not supported.");
            }
            $comparators[] = ['property' => $property, 'isAscending' => $ascending];
        }

        return $comparators;
    }
}
