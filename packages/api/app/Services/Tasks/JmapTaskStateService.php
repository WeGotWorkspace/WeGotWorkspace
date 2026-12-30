<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Models\JmapTaskState;
use App\Services\Tasks\Conversion\IcsJmapTaskConverter;
use Illuminate\Database\Eloquent\Builder;

/**
 * Per-task JMAP rows (#3170 chunk C): the ids Task/changes reports destroyed
 * once their object, or their list, is gone.
 *
 * A row is written when a task is read over JMAP, from the REST-shaped task
 * the repository returns (its `id`, `taskListId` and quoted `etag`). It
 * follows a task that moves. Rows outlive the task on purpose, so a destroy
 * can still name every id a client was handed (as on Calendar).
 */
final class JmapTaskStateService
{
    /**
     * @param  list<string>  $taskIds
     * @return array<string, JmapTaskState>
     */
    public function rowsFor(string $username, array $taskIds): array
    {
        if ($taskIds === []) {
            return [];
        }

        return JmapTaskState::query()->where('username', $username)->whereIn('task_id', $taskIds)->get()->keyBy('task_id')->all();
    }

    /**
     * Makes sure the row of a REST-shaped task matches it. A known row is
     * trusted when its list, object and etag still match; a concurrent insert
     * of the same (username, task_id) is read back by firstOrCreate.
     *
     * @param  array<string, mixed>  $restTask  with `id`, `taskListId` and `etag`
     */
    public function record(string $username, array $restTask, ?JmapTaskState $known = null): void
    {
        $taskId = (string) ($restTask['id'] ?? '');
        $taskListId = (string) ($restTask['taskListId'] ?? '');
        $etag = is_string($restTask['etag'] ?? null) && $restTask['etag'] !== '' ? $restTask['etag'] : null;
        $objectUri = IcsJmapTaskConverter::parseTaskId($taskId)['objectUri'];

        $row = $known ?? JmapTaskState::query()->firstOrCreate(
            ['username' => $username, 'task_id' => $taskId],
            ['task_list_id' => $taskListId, 'object_uri' => $objectUri, 'etag' => $etag],
        );
        if ($row->task_list_id === $taskListId && $row->object_uri === $objectUri && $row->etag === $etag) {
            return;
        }
        // A task that moved lists keeps its id; its row follows it.
        $row->task_list_id = $taskListId;
        $row->object_uri = $objectUri;
        $row->etag = $etag;
        $row->save();
    }

    /**
     * {@see record()} for many REST-shaped tasks: one read of their rows, one
     * insert for the new ones, a write per row that changed.
     *
     * @param  list<array<string, mixed>>  $restTasks  each with `id`, `taskListId` and `etag`
     */
    public function recordMany(string $username, array $restTasks): void
    {
        $known = $this->rowsFor($username, array_values(array_unique(array_map(static fn (array $t): string => (string) ($t['id'] ?? ''), $restTasks))));
        $new = [];
        foreach ($restTasks as $restTask) {
            $taskId = (string) ($restTask['id'] ?? '');
            if (isset($known[$taskId])) {
                $this->record($username, $restTask, $known[$taskId]);

                continue;
            }
            $new[$taskId] ??= $restTask;
        }
        if ($new === []) {
            return;
        }
        $now = now();
        $rows = array_map(static fn (array $restTask): array => [
            'username' => $username,
            'task_id' => (string) ($restTask['id'] ?? ''),
            'task_list_id' => (string) ($restTask['taskListId'] ?? ''),
            'object_uri' => IcsJmapTaskConverter::parseTaskId((string) ($restTask['id'] ?? ''))['objectUri'],
            'etag' => is_string($restTask['etag'] ?? null) && $restTask['etag'] !== '' ? $restTask['etag'] : null,
            'created_at' => $now,
            'updated_at' => $now,
        ], array_values($new));
        foreach (array_chunk($rows, 200) as $chunk) {
            // Ignore: a concurrent read may have inserted the same (username, task_id).
            JmapTaskState::query()->insertOrIgnore($chunk);
        }
    }

    /**
     * Task ids ever handed out for an object uri in this list.
     *
     * @return list<string>
     */
    public function idsForObject(string $username, string $taskListId, string $objectUri): array
    {
        return $this->ids(JmapTaskState::query()
            ->where('username', $username)
            ->where('task_list_id', $taskListId)
            ->where('object_uri', $objectUri));
    }

    /**
     * Task ids ever handed out for a list: all destroyed when the list is gone.
     *
     * @return list<string>
     */
    public function idsForList(string $username, string $taskListId): array
    {
        return $this->ids(JmapTaskState::query()->where('username', $username)->where('task_list_id', $taskListId));
    }

    /**
     * @param  Builder<JmapTaskState>  $query
     * @return list<string>
     */
    private function ids(Builder $query): array
    {
        return array_values(array_map(strval(...), $query->pluck('task_id')->all()));
    }
}
