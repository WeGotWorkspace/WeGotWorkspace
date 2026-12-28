<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Tasks\JmapTaskWriter;
use App\Services\Tasks\TaskListRepository;

/**
 * Task/set (draft-ietf-jmap-tasks-07 §4.5, #3170). The top-level ifInState is
 * the account state (RFC 8620 §5.3). The vendor argument `wgw:ifMatch`
 * (`{taskId: etag}`, spec decision 3) guards each listed update or destroy on
 * its own: a stale etag refuses only that id with `wgw:etagMismatch`, and the
 * other ids still apply. A create with a `uid` the list already holds returns
 * that task in `created` (#2155). A changed `taskListIds` moves the task; a
 * task sharing its file with other tasks cannot move (`invalidProperties`).
 */
final class TaskSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly JmapTaskWriter $writer,
        private readonly TaskListRepository $taskLists,
    ) {}

    public function handle(string $username, array $args): array
    {
        $oldState = $this->taskLists->jmapState($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);
        $ifMatch = self::ifMatch($args['wgw:ifMatch'] ?? null);

        $result = ['created' => [], 'updated' => [], 'destroyed' => [], 'notCreated' => [], 'notUpdated' => [], 'notDestroyed' => []];
        foreach ($create as $creationId => $task) {
            [$created, $error] = is_array($task) ? $this->writer->create($username, $task) : [null, self::notAnObject()];
            self::record($result, 'created', 'notCreated', (string) $creationId, $created, $error);
        }
        foreach ($update as $taskId => $patch) {
            [$updated, $error] = is_array($patch) ? $this->writer->update($username, (string) $taskId, $patch, $ifMatch[(string) $taskId] ?? null) : [null, self::notAnObject()];
            self::record($result, 'updated', 'notUpdated', (string) $taskId, $updated, $error);
        }
        foreach ($destroy as $taskId) {
            $taskId = (string) $taskId;
            $error = $this->writer->destroy($username, $taskId, $ifMatch[$taskId] ?? null);
            if ($error === null) {
                $result['destroyed'][] = $taskId;
            } else {
                $result['notDestroyed'][$taskId] = $error;
            }
        }

        return ['accountId' => $username, 'oldState' => $oldState, 'newState' => $this->taskLists->jmapState($username)] + $result;
    }

    public static function name(): string
    {
        return 'Task/set';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    /**
     * @param  array<string, mixed>  $result
     * @param  array<string, mixed>|null  $entry
     * @param  array<string, mixed>|null  $error
     */
    private static function record(array &$result, string $ok, string $not, string $key, ?array $entry, ?array $error): void
    {
        if ($error === null) {
            $result[$ok][$key] = $entry;
        } else {
            $result[$not][$key] = $error;
        }
    }

    /**
     * `wgw:ifMatch`: a map of task id to the etag the client last read.
     *
     * @return array<string, string>
     */
    private static function ifMatch(mixed $raw): array
    {
        if ($raw === null) {
            return [];
        }
        if (! is_array($raw) || ($raw !== [] && array_is_list($raw))) {
            throw new JmapMethodException('invalidArguments', 'wgw:ifMatch must map task ids to etags.');
        }
        if (count($raw) > JmapCapabilities::MAX_OBJECTS_IN_SET) {
            throw new JmapMethodException('requestTooLarge', 'wgw:ifMatch exceeds maxObjectsInSet.');
        }
        $etags = [];
        foreach ($raw as $taskId => $etag) {
            if (! is_string($etag) || trim($etag) === '') {
                throw new JmapMethodException('invalidArguments', 'wgw:ifMatch must map task ids to etags.');
            }
            $etags[(string) $taskId] = $etag;
        }

        return $etags;
    }

    /** @return array<string, mixed> */
    private static function notAnObject(): array
    {
        return ['type' => 'invalidProperties', 'description' => 'Expected a Task object.', 'properties' => []];
    }
}
