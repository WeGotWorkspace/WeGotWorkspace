<?php

declare(strict_types=1);

namespace App\Services\Tasks;

use App\Exceptions\ApiHttpException;
use App\Http\Requests\Api\V1\TaskPatchRequest;
use App\Http\Support\OptimisticConcurrency;
use App\Services\Jmap\JmapPatchObject;
use App\Services\Jmap\JmapSetErrors;
use Illuminate\Support\Facades\Validator;

/**
 * Task/set writes (#3170 chunk C). Each one becomes the REST create, patch or
 * delete of {@see TaskRepository}, so the VTODO write path stays one path
 * (organizer pin, assignee guard, in-place patch, move, notifications).
 *
 * An update is a PatchObject on the JMAP task as read. Only the properties it
 * changes reach the repository. A changed `taskListIds` moves the task. An
 * etag from the vendor `wgw:ifMatch` argument (spec decision 3) is the REST
 * If-Match of that one write, checked on the locked row; a stale one gives the
 * SetError `wgw:etagMismatch` with the current `wgw:etag`. Without it the
 * write is unguarded.
 */
final class JmapTaskWriter
{
    /** Server-set or immutable after create. */
    private const IMMUTABLE = ['id', 'uid', '@type', 'wgw:etag', 'isDraft'];

    /** Id-keyed maps a PatchObject pointer may add the first entry to. */
    private const MAPS = ['keywords', 'participants', 'alerts', 'recurrenceOverrides'];

    /** Field names the REST validation reports, as the JMAP client sent them. */
    private const JMAP_NAMES = ['workflowStatus' => 'progress', 'progress' => 'percentComplete', 'categories' => 'keywords'];

    public function __construct(
        private readonly TaskRepository $tasks,
        private readonly JmapTaskReader $reader,
    ) {}

    /**
     * @param  array<string, mixed>  $task
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null} created entry, or SetError
     */
    public function create(string $username, array $task): array
    {
        return $this->attempt(null, null, function () use ($username, $task): array {
            $invalid = array_values(array_intersect(['id', 'wgw:etag'], array_keys($task)));
            if (($task['@type'] ?? 'Task') !== 'Task') {
                $invalid[] = '@type';
            }
            $listId = self::singleListId($task['taskListIds'] ?? null);
            if ($listId === null) {
                $invalid[] = 'taskListIds';
            }
            if ($invalid !== []) {
                throw self::invalid($invalid);
            }
            unset($task['@type'], $task['isDraft']);
            $payload = JmapTaskMapper::toRestPayload($task);
            $payload['taskListIds'] = [(string) $listId => true];
            self::validate($payload, self::createRules());

            // A resend with the client's uid gets the task it already made (#2155).
            $rest = $this->tasks->existingCreateForRetry($username, $payload);
            if ($rest === null) {
                try {
                    $rest = $this->tasks->create($username, $payload);
                } catch (ApiHttpException $e) {
                    // Two sends raced: the loser gets the task the winner made.
                    $rest = $e->errorCode() === 'alreadyExists' ? $this->tasks->existingCreateForRetry($username, $payload) : null;
                    if ($rest === null) {
                        throw $e;
                    }
                }
            }
            $created = $this->reader->toJmap($username, $rest);

            return ['id' => $created['id'], 'uid' => $created['uid'] ?? null, 'wgw:etag' => $created['wgw:etag']];
        });
    }

    /**
     * @param  array<string, mixed>  $patch
     * @param  string|null  $ifMatch  the etag the client last read (`wgw:ifMatch`); null writes unguarded
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null} updated entry, or SetError
     */
    public function update(string $username, string $taskId, array $patch, ?string $ifMatch = null): array
    {
        return $this->attempt($username, $taskId, function () use ($username, $taskId, $patch, $ifMatch): array {
            $current = $this->reader->task($username, $taskId);
            if ($current === null) {
                throw new ApiHttpException(404, 'Task not found.', 'not_found');
            }
            $etag = $current['wgw:etag'];
            // A patch that changes nothing still answers a stale etag.
            if ($ifMatch !== null && ! OptimisticConcurrency::ifMatchSatisfied($ifMatch, is_string($etag) ? $etag : null)) {
                throw new ApiHttpException(412, 'Task etag does not match wgw:ifMatch.', 'precondition_failed');
            }
            // An absent map reads as empty, so a pointer such as `keywords/<tag>` or
            // `participants/<id>` still adds the first entry.
            foreach (self::MAPS as $map) {
                $current[$map] ??= [];
            }
            $next = JmapPatchObject::apply($current, $patch, []);

            $changed = [];
            foreach (array_keys($current + $next) as $key) {
                if (($current[$key] ?? null) !== ($next[$key] ?? null)) {
                    $changed[$key] = $next[$key] ?? null;
                }
            }
            // The REST merge works per entry for these maps, so an entry the
            // patch removed has to be sent as an explicit null.
            foreach (['alerts', 'participants', 'recurrenceOverrides'] as $key) {
                if (! array_key_exists($key, $changed) || ! is_array($current[$key] ?? null)) {
                    continue;
                }
                $kept = is_array($next[$key] ?? null) ? $next[$key] : [];
                $removed = array_fill_keys(array_map('strval', array_keys(array_diff_key($current[$key], $kept))), null);
                $changed[$key] = $kept + $removed;
            }
            $immutable = array_values(array_intersect(self::IMMUTABLE, array_keys($changed)));
            if ($immutable !== []) {
                throw self::invalid($immutable);
            }

            $targetListId = null;
            if (array_key_exists('taskListIds', $changed)) {
                $targetListId = self::singleListId($changed['taskListIds']) ?? throw self::invalid(['taskListIds']);
                unset($changed['taskListIds']);
            }
            $restPatch = JmapTaskMapper::toRestPayload($changed);
            self::validate($restPatch, self::patchRules());
            if ($restPatch === [] && $targetListId === null) {
                return ['wgw:etag' => $etag];
            }

            try {
                $rest = $this->tasks->patch($username, $taskId, $restPatch, $ifMatch, null, $ifMatch !== null, $targetListId);
            } catch (ApiHttpException $e) {
                // A task sharing its file with other tasks cannot move on its own.
                if ($targetListId !== null && in_array($e->errorCode(), ['conflict', 'alreadyExists'], true)) {
                    throw self::invalid(['taskListIds'], $e->getMessage());
                }
                throw $e;
            }

            return ['wgw:etag' => $this->reader->toJmap($username, $rest)['wgw:etag']];
        });
    }

    /**
     * @param  string|null  $ifMatch  the etag the client last read (`wgw:ifMatch`); null deletes unguarded
     * @return array<string, mixed>|null SetError, or null when destroyed
     */
    public function destroy(string $username, string $taskId, ?string $ifMatch = null): ?array
    {
        return $this->attempt($username, $taskId, function () use ($username, $taskId, $ifMatch): array {
            $this->tasks->delete($username, $taskId, $ifMatch, null, $ifMatch !== null);

            return [];
        })[1];
    }

    /**
     * A refused precondition becomes `wgw:etagMismatch` with the task's current
     * etag, so the client can show its conflict dialog without another read.
     *
     * @param  callable(): array<string, mixed>  $write
     * @return array{0: array<string, mixed>|null, 1: array<string, mixed>|null}
     */
    private function attempt(?string $username, ?string $taskId, callable $write): array
    {
        try {
            return [$write(), null];
        } catch (ApiHttpException $e) {
            if ($e->getStatusCode() === 412 && $username !== null && $taskId !== null) {
                return [null, [
                    'type' => 'wgw:etagMismatch',
                    'description' => 'The task changed since the etag in wgw:ifMatch.',
                    'wgw:etag' => $this->reader->task($username, $taskId)['wgw:etag'] ?? null,
                ]];
            }

            if (in_array($e->errorCode(), [TaskAssigneeGuard::INVALID_PARTICIPANT, TaskAssigneeGuard::STALE_PARTICIPANT_ID], true)) {
                return [null, [
                    'type' => 'invalidParticipant',
                    'description' => $e->getMessage(),
                    'properties' => ['participants'],
                ]];
            }

            return [null, JmapSetErrors::fromApiException($e)];
        }
    }

    /** The one list a `taskListIds` names (maxTaskListsPerTask is 1), else null. */
    private static function singleListId(mixed $taskListIds): ?string
    {
        if (! is_array($taskListIds) || count($taskListIds) !== 1) {
            return null;
        }
        $id = (string) array_key_first($taskListIds);

        return $id !== '' && $taskListIds[array_key_first($taskListIds)] === true ? $id : null;
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  array<string, mixed>  $rules
     */
    private static function validate(array $payload, array $rules): void
    {
        $validator = Validator::make($payload, $rules);
        if (! $validator->fails()) {
            return;
        }
        $names = [];
        foreach (array_keys($validator->errors()->messages()) as $key) {
            $field = explode('.', (string) $key)[0];
            $names[self::JMAP_NAMES[$field] ?? $field] = true;
        }

        throw self::invalid(array_keys($names), $validator->errors()->first());
    }

    /**
     * The REST PATCH rules for the writable fields; the JMAP path checks the
     * immutable ones itself, and `sortOrder` is writable on any write (spec decision 3).
     *
     * @return array<string, mixed>
     */
    private static function patchRules(): array
    {
        return array_filter(
            (new TaskPatchRequest)->rules(),
            static fn (mixed $rule): bool => $rule !== ['prohibited'],
        );
    }

    /** @return array<string, mixed> */
    private static function createRules(): array
    {
        return array_merge(self::patchRules(), [
            'title' => ['required', 'string', 'min:1', 'max:4096'],
            'uid' => ['sometimes', 'string', 'max:255'],
        ]);
    }

    /**
     * @param  list<string>  $properties
     */
    private static function invalid(array $properties, ?string $message = null): ApiHttpException
    {
        return new ApiHttpException(400, $message ?? 'Invalid task properties: '.implode(', ', $properties).'.', 'invalidProperties', $properties);
    }
}
