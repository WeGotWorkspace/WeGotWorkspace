<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Exceptions\ApiHttpException;
use App\Models\CalendarObject;
use App\Services\Tasks\Conversion\IcsToJmapTaskConverter;

/**
 * The draft-ietf-jmap-tasks-07 wire shape of a task (#3170, spec decision 3),
 * on top of the REST shape {@see TaskMapper} builds. The REST mapper is not
 * changed: REST keeps its shape until its routes are removed.
 *
 * Read: `taskListId` becomes `taskListIds`, `workflowStatus` becomes the
 * JSCalendar `progress` string, the integer `progress` becomes
 * `percentComplete`, the shared list tags (VTODO CATEGORIES) become
 * `keywords`, and `useDefaultAlerts` is always false. `etag` and `icsProps`
 * are not sent: concurrency uses JMAP states, and unknown properties stay in
 * the stored ICS. `recurrenceRules` is RFC 8984 as in REST; the REST-only
 * legacy copy (`recurrenceRulesLegacy`, #3145) is not sent.
 *
 * Write: {@see self::toRestPayload()} turns a (partial) JMAP Task into the
 * REST payload the repository writes, so every write keeps the one VTODO
 * write path (organizer pin, assignee guard, in-place patch).
 *
 * `keywords` deviates from -07 §4.2, which stores them per user: here they
 * are the list's shared tags, as CalDAV clients see them (decided 2026-12-26).
 */
final class JmapTaskMapper
{
    /** -07 / RFC 8984 §5.2.5. `failed` is stored as STATUS:CANCELLED (lossy). */
    public const PROGRESS_VALUES = ['needs-action', 'in-process', 'completed', 'failed', 'cancelled'];

    /** What a task without STATUS reads as (RFC 8984 §5.2.5 default). */
    public const DEFAULT_PROGRESS = 'needs-action';

    /** REST-only fields: never sent over JMAP, refused on a JMAP write. */
    private const REST_ONLY_FIELDS = [
        'taskListId', 'workflowStatus', 'categories', 'etag', 'icsProps', IcsToJmapTaskConverter::LEGACY_RECURRENCE_RULES,
    ];

    public function __construct(
        private readonly TaskMapper $tasks,
    ) {}

    /** A mapper that reads participants as `$viewer` may see them (#2172). */
    public function forViewer(string $viewer): self
    {
        return new self($this->tasks->forViewer($viewer));
    }

    /**
     * @return list<array<string, mixed>>
     */
    public function toTasks(CalendarObject $object, string $taskListId): array
    {
        return array_map(self::fromRest(...), $this->tasks->toTasks($object, $taskListId));
    }

    /**
     * @return array<string, mixed>|null
     */
    public function toTask(CalendarObject $object, string $taskListId, ?string $vtodoUid = null): ?array
    {
        $task = $this->tasks->toTask($object, $taskListId, $vtodoUid);

        return $task === null ? null : self::fromRest($task);
    }

    /**
     * A REST-shaped task as a -07 Task. Key order follows the REST shape.
     *
     * @param  array<string, mixed>  $task
     * @return array<string, mixed>
     */
    public static function fromRest(array $task): array
    {
        $jmap = [];
        foreach ($task as $key => $value) {
            match ($key) {
                'taskListId' => $jmap['taskListIds'] = is_string($value) && $value !== '' ? [$value => true] : [],
                'workflowStatus' => $jmap['progress'] = self::progressFromWorkflow($value),
                'progress' => $jmap['percentComplete'] = is_int($value) ? $value : null,
                'categories' => $jmap['keywords'] = self::keywordsFromCategories($value),
                'recurrenceOverrides' => $jmap[$key] = is_array($value)
                    ? array_map(static fn ($patch) => is_array($patch) ? self::overrideFromRest($patch) : $patch, $value)
                    : $value,
                'etag', 'icsProps', IcsToJmapTaskConverter::LEGACY_RECURRENCE_RULES => null,
                default => $jmap[$key] = $value,
            };
        }
        $jmap['progress'] ??= self::DEFAULT_PROGRESS;
        $jmap['useDefaultAlerts'] = false;

        return $jmap;
    }

    /**
     * A (partial) -07 Task as the REST payload for a create or patch. Only the
     * keys present are translated, including each recurrence override patch;
     * everything else passes through for the repository's own checks.
     * `taskListIds` is left for the caller (moving a task is not a patch).
     *
     * @param  array<string, mixed>  $task
     * @return array<string, mixed>
     *
     * @throws ApiHttpException invalidProperties, naming each bad property
     */
    public static function toRestPayload(array $task): array
    {
        $invalid = [];
        $payload = self::translatePatch($task, '', $invalid);

        if ($invalid !== []) {
            throw new ApiHttpException(400, 'Invalid task properties: '.implode(', ', $invalid).'.', 'invalidProperties', $invalid);
        }

        return $payload;
    }

    /**
     * One Task, or one recurrence override patch, as REST. `$prefix` names the
     * path of an override patch in `$invalid`.
     *
     * @param  array<string, mixed>  $task
     * @param  list<string>  $invalid
     * @return array<string, mixed>
     */
    private static function translatePatch(array $task, string $prefix, array &$invalid): array
    {
        foreach (self::REST_ONLY_FIELDS as $field) {
            if (array_key_exists($field, $task)) {
                $invalid[] = $prefix.$field;
            }
        }
        $payload = [];
        foreach ($task as $key => $value) {
            if (in_array($key, self::REST_ONLY_FIELDS, true)) {
                continue;
            }
            switch ($key) {
                case 'progress':
                    if ($value !== null && ! in_array($value, self::PROGRESS_VALUES, true)) {
                        $invalid[] = $prefix.'progress';
                        break;
                    }
                    $payload['workflowStatus'] = $value;
                    break;
                case 'percentComplete':
                    if ($value !== null && (! is_int($value) || $value < 0 || $value > 100)) {
                        $invalid[] = $prefix.'percentComplete';
                        break;
                    }
                    $payload['progress'] = $value;
                    break;
                case 'keywords':
                    $categories = self::categoriesFromKeywords($value);
                    if ($categories === null) {
                        $invalid[] = $prefix.'keywords';
                        break;
                    }
                    $payload['categories'] = $categories;
                    break;
                case 'useDefaultAlerts':
                    // No default alerts exist yet, so only false is meaningful.
                    if ($value !== false) {
                        $invalid[] = $prefix.'useDefaultAlerts';
                    }
                    break;
                case 'recurrenceOverrides':
                    if ($prefix !== '' || ! is_array($value)) {
                        $payload[$key] = $value;
                        break;
                    }
                    $overrides = [];
                    foreach ($value as $recurrenceId => $patch) {
                        $overrides[$recurrenceId] = is_array($patch)
                            ? self::translatePatch($patch, 'recurrenceOverrides/'.$recurrenceId.'/', $invalid)
                            : $patch;
                    }
                    $payload[$key] = $overrides;
                    break;
                default:
                    $payload[$key] = $value;
            }
        }

        return $payload;
    }

    /**
     * A REST override patch with the -07 names (no defaults added).
     *
     * @param  array<string, mixed>  $patch
     * @return array<string, mixed>
     */
    private static function overrideFromRest(array $patch): array
    {
        $out = [];
        foreach ($patch as $key => $value) {
            match ($key) {
                'workflowStatus' => $out['progress'] = self::progressFromWorkflow($value),
                'progress' => $out['percentComplete'] = is_int($value) ? $value : null,
                'categories' => $out['keywords'] = self::keywordsFromCategories($value),
                default => $out[$key] = $value,
            };
        }

        return $out;
    }

    private static function progressFromWorkflow(mixed $workflowStatus): string
    {
        return is_string($workflowStatus) && in_array($workflowStatus, self::PROGRESS_VALUES, true)
            ? $workflowStatus
            : self::DEFAULT_PROGRESS;
    }

    /**
     * @return array<string, true>|null
     */
    private static function keywordsFromCategories(mixed $categories): ?array
    {
        if (! is_array($categories) || $categories === []) {
            return null;
        }
        $keywords = [];
        foreach ($categories as $category) {
            if (is_string($category) && $category !== '') {
                $keywords[$category] = true;
            }
        }

        return $keywords === [] ? null : $keywords;
    }

    /**
     * RFC 8984 §4.2.9: `String[Boolean]`, every value true. Null clears.
     *
     * @return list<string>|null null when the value is not a keyword set
     */
    private static function categoriesFromKeywords(mixed $keywords): ?array
    {
        if ($keywords === null) {
            return [];
        }
        if (! is_array($keywords)) {
            return null;
        }
        $categories = [];
        foreach ($keywords as $keyword => $enabled) {
            $keyword = (string) $keyword;
            if ($enabled !== true || trim($keyword) === '' || strlen($keyword) > 255) {
                return null;
            }
            $categories[] = $keyword;
        }

        return $categories;
    }
}
