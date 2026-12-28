<?php

declare(strict_types=1);

namespace App\Services\Notify\Sources;

use App\Services\Notify\NotificationSource;
use App\Services\Notify\TaskAssignedNotify;
use App\Services\Notify\TaskStatusChangedNotify;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use App\Services\Tasks\TaskLocator;
use App\Services\Threads\ThreadAuthorNames;

/**
 * tasks.assigned and tasks.status_changed from the task (#3034, chunk B4). A
 * row keeps the task id, the actor's username and, for a status change, the
 * list id and both statuses; the task's title and the actor's name are read
 * when the row is shown, from a task the reader can still reach
 * ({@see TaskLocator::findMany}, one batch for the whole inbox). Deleted, or
 * no longer reachable: nothing.
 */
final class TaskNoticeNotificationSource implements NotificationSource
{
    /** What a task notice row keeps: ids, the username, the statuses, the scope. */
    private const REFERENCES = ['actorUsername', 'fromStatus', 'groupSlug', 'projectId', 'taskId', 'taskListId', 'toStatus'];

    /** Copied text that rows written before chunk B4 carry. */
    private const TEXT_KEYS = ['actor', 'summary'];

    public function __construct(
        private readonly TaskLocator $locator,
        private readonly IcsJmapTaskConverter $converter,
    ) {}

    public function kinds(): array
    {
        return ['tasks.'.TaskAssignedNotify::ACTION, 'tasks.'.TaskStatusChangedNotify::ACTION];
    }

    public function handles(array $data): bool
    {
        foreach (self::TEXT_KEYS as $key) {
            if (array_key_exists($key, $data)) {
                return false;
            }
        }

        return is_string($data['taskId'] ?? null) && $data['taskId'] !== '';
    }

    public function references(array $facts): array
    {
        return array_intersect_key($facts, array_flip(self::REFERENCES));
    }

    public function resolve(string $reader, array $rows): array
    {
        $taskIds = [];
        $actors = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $taskIds[] = (string) $data['taskId'];
            $actors[] = (string) ($data['actorUsername'] ?? '');
        }
        $tasks = $this->locator->findMany($reader, array_values(array_unique($taskIds)));
        $names = ThreadAuthorNames::lookup(array_values(array_unique($actors)));

        $titles = [];
        $out = [];
        foreach ($rows as $row) {
            $data = is_array($row->data) ? $row->data : [];
            $taskId = (string) $data['taskId'];
            $found = $tasks[$taskId] ?? null;
            $title = $found === null ? null : ($titles[$taskId] ??= $this->title($found['object']->calendardata, (string) $found['object']->uri, $found['vtodoUid']));
            if ($title === null) {
                $out[(string) $row->id] = null;

                continue;
            }
            $actor = (string) ($data['actorUsername'] ?? '');
            $out[(string) $row->id] = [
                ...$data,
                'actor' => $actor === '' ? 'Someone' : ($names[$actor] ?? $actor),
                'summary' => $title,
            ];
        }

        return $out;
    }

    /** The task's title, or null when the object holds no such task. */
    private function title(mixed $calendarData, string $uri, ?string $vtodoUid): ?string
    {
        $raw = is_string($calendarData) ? $calendarData : (string) $calendarData;
        $task = $raw === '' ? null : $this->converter->taskFromIcsComponent($raw, $uri, '', $vtodoUid);

        return $task === null ? null : trim((string) ($task['title'] ?? ''));
    }
}
