<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Dav\Server\WgwCalendarBackendFactory;
use App\Exceptions\ApiHttpException;
use App\Http\Support\OptimisticConcurrency;
use App\Models\CalendarInstance;
use App\Models\CalendarObject;
use App\Models\JmapTaskState;
use App\Services\Calendars\CalDavCollections;
use App\Services\Calendars\CalendarCollectionAccess;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapMethodException;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\VObject\VObjectPayloadGuard;

/**
 * Reads tasks in the draft-ietf-jmap-tasks-07 shape (#3170 chunk C): every
 * task the caller can see, one task by id, and the per-task delta of one task
 * list since a Sabre synctoken. Reads go through {@see TaskRepository}, so the
 * participants and access rules are the REST ones; each read records the
 * task's row in {@see JmapTaskStateService} for Task/changes.
 */
final class JmapTaskReader
{
    public function __construct(
        private readonly TaskRepository $tasks,
        private readonly TaskListRepository $taskLists,
        private readonly CalendarCollectionAccess $collectionAccess,
        private readonly CalDavCollections $collections,
        private readonly WgwCalendarBackendFactory $backends,
        private readonly TaskMapper $mapper,
        private readonly JmapTaskStateService $states,
        private readonly TaskLocator $locator,
        private readonly TaskQueryIndex $queryIndex,
    ) {}

    /**
     * The caller's task lists by id: the scope of the account state.
     *
     * @return array<string, CalendarInstance>
     */
    public function lists(string $username): array
    {
        $lists = [];
        foreach ($this->collectionAccess->accessibleInstances($username, CollectionKind::TaskList) as $instance) {
            $lists[$this->taskLists->apiIdForInstance($instance)] = $instance;
        }

        return $lists;
    }

    /**
     * @param  array<string, CalendarInstance>  $lists
     * @return array<string, string> task list id => synctoken
     */
    public function tokens(array $lists): array
    {
        return $this->taskLists->syncTokensFor($lists);
    }

    /**
     * Every task in one list, in the JMAP shape.
     *
     * @return list<array<string, mixed>>
     */
    public function tasksInList(string $username, string $taskListId): array
    {
        $rest = $this->tasks->list($username, $taskListId)['list'];
        $known = $this->states->rowsFor($username, array_map(static fn (array $t): string => (string) ($t['id'] ?? ''), $rest));

        return array_map(fn (array $task): array => $this->toJmap($username, $task, $known[(string) ($task['id'] ?? '')] ?? null), $rest);
    }

    /**
     * Every task in one list as Task/query reads it (#3304): from the stored
     * index, not the VTODOs, with the list's id in `taskListIds`. Each comes
     * with the REST fields its state row needs once it is handed out.
     *
     * @return list<array{task: array<string, mixed>, rest: array{id: string, taskListId: string, etag: string|null}}>
     */
    public function queryTasksInList(string $username, string $taskListId): array
    {
        $instance = $this->taskLists->findAccessibleTaskList($username, $taskListId);
        if ($instance === null) {
            throw new ApiHttpException(404, 'Task list not found.', 'not_found');
        }

        return array_map(static fn (array $indexed): array => [
            'task' => ['taskListIds' => [$taskListId => true]] + $indexed['task'],
            'rest' => [
                'id' => (string) $indexed['task']['id'],
                'taskListId' => $taskListId,
                'etag' => OptimisticConcurrency::formatEtag($indexed['etag']),
            ],
        ], $this->queryIndex->tasks((int) $instance->calendarid));
    }

    /**
     * Records the state rows of the tasks a Task/query page hands out.
     *
     * @param  list<array<string, mixed>>  $restTasks  each with `id`, `taskListId` and `etag`
     */
    public function recordHandedOut(string $username, array $restTasks): void
    {
        $this->states->recordMany($username, $restTasks);
    }

    /**
     * Many tasks by id (#3304), as {@see task()} reads each: the ids are
     * resolved in one batch, so list access is computed once per request,
     * not once per id. An id the caller cannot see (or over the payload
     * bounds) is null. Keyed by id, in the order asked.
     *
     * @param  list<string>  $taskIds
     * @return array<string, array<string, mixed>|null>
     */
    public function tasksByIds(string $username, array $taskIds): array
    {
        $located = $this->locator->findMany($username, $taskIds);
        $mapper = $this->mapper->forViewer($username);
        $rest = [];
        foreach ($taskIds as $taskId) {
            if (array_key_exists($taskId, $rest)) {
                continue;
            }
            $found = $located[$taskId] ?? null;
            $rest[$taskId] = $found === null ? null : $this->restTask($mapper, $found);
        }
        $this->states->recordMany($username, array_values(array_filter($rest)));

        return array_map(static fn (?array $task): ?array => $task === null ? null : self::jmapShape($task), $rest);
    }

    /**
     * @param  array{object: CalendarObject, instance: CalendarInstance, vtodoUid: string|null}  $found
     * @return array<string, mixed>|null
     */
    private function restTask(TaskMapper $mapper, array $found): ?array
    {
        try {
            return $mapper->toTask($found['object'], $this->taskLists->apiIdForInstance($found['instance']), $found['vtodoUid']);
        } catch (ApiHttpException $e) {
            if ($e->getStatusCode() === 404 || VObjectPayloadGuard::isPayloadBoundError($e)) {
                return null;
            }
            throw $e;
        }
    }

    /**
     * One task, or null when the caller cannot see it (or it is over the payload bounds).
     *
     * @return array<string, mixed>|null
     */
    public function task(string $username, string $taskId): ?array
    {
        try {
            return $this->toJmap($username, $this->tasks->show($username, $taskId));
        } catch (ApiHttpException $e) {
            if ($e->getStatusCode() === 404 || VObjectPayloadGuard::isPayloadBoundError($e)) {
                return null;
            }
            throw $e;
        }
    }

    /**
     * A REST-shaped task as a JMAP task with its read-only `wgw:etag` (spec decision 3).
     *
     * @param  array<string, mixed>  $restTask
     * @return array<string, mixed>
     */
    public function toJmap(string $username, array $restTask, ?JmapTaskState $known = null): array
    {
        $this->states->record($username, $restTask, $known);

        return self::jmapShape($restTask);
    }

    /**
     * @param  array<string, mixed>  $restTask
     * @return array<string, mixed>
     */
    private static function jmapShape(array $restTask): array
    {
        $task = JmapTaskMapper::fromRest($restTask);
        $task['wgw:etag'] = is_string($restTask['etag'] ?? null) ? $restTask['etag'] : null;

        return $task;
    }

    /**
     * The task ids created, updated and destroyed in one list since `$since`
     * (null: every task in it is created). Sabre logs object uris; each is read
     * again to name the ids a client holds (`<base>#<uid>` for multi-VTODO files).
     *
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>}
     */
    public function changesInList(string $username, string $taskListId, CalendarInstance $instance, ?string $since): array
    {
        $current = (int) ($instance->calendar->synctoken ?? 0);
        if ($since !== null && (! ctype_digit($since) || (int) $since > $current)) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }
        $changes = $this->backends->calBackend()->getChangesForCalendar($this->collections->backendId($instance), $since ?? '0', 1);
        if ($changes === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        $calendarId = (int) $instance->calendarid;
        $created = $this->idsByUri($calendarId, $taskListId, $changes['added'] ?? []);
        $updated = $this->idsByUri($calendarId, $taskListId, $changes['modified'] ?? []);

        $destroyed = [];
        foreach ($changes['deleted'] ?? [] as $uri) {
            $uri = (string) $uri;
            if ($uri !== '') {
                array_push($destroyed, IcsJmapTaskConverter::taskIdFromUri($uri), ...$this->states->idsForObject($username, $taskListId, $uri));
            }
        }
        // A file that lost a VTODO (or changed between one and many) drops the ids it no longer has.
        foreach ($updated as $uri => $ids) {
            array_push($destroyed, ...array_diff($this->states->idsForObject($username, $taskListId, (string) $uri), $ids));
        }

        return [
            'created' => self::flatten($created),
            'updated' => self::flatten($updated),
            'destroyed' => array_values(array_unique($destroyed)),
        ];
    }

    /**
     * @param  list<mixed>  $uris
     * @return array<string, list<string>>
     */
    private function idsByUri(int $calendarId, string $taskListId, array $uris): array
    {
        $byUri = [];
        foreach ($uris as $uri) {
            $uri = (string) $uri;
            if ($uri === '') {
                // Sabre logs a list property change as an entry without an object uri.
                continue;
            }
            $object = CalendarObject::query()->where('calendarid', $calendarId)->where('uri', $uri)->first();
            if ($object === null) {
                $byUri[$uri] = [IcsJmapTaskConverter::taskIdFromUri($uri)];

                continue;
            }
            if ((string) $object->componenttype !== 'VTODO') {
                continue;
            }
            try {
                $tasks = $this->mapper->toTasks($object, $taskListId, true);
            } catch (ApiHttpException $e) {
                if (! VObjectPayloadGuard::isPayloadBoundError($e)) {
                    throw $e;
                }
                $tasks = [];
            }
            $byUri[$uri] = array_values(array_filter(array_map(static fn (array $t): string => (string) ($t['id'] ?? ''), $tasks)));
        }

        return $byUri;
    }

    /**
     * @param  array<string, list<string>>  $byUri
     * @return list<string>
     */
    private static function flatten(array $byUri): array
    {
        return array_values(array_unique(array_merge([], ...array_values($byUri))));
    }
}
