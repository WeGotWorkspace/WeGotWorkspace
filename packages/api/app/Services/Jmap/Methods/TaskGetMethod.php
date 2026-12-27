<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Tasks\JmapTaskMapper;
use App\Services\Tasks\JmapTaskReader;
use App\Services\Tasks\TaskListRepository;

/**
 * Task/get (draft-ietf-jmap-tasks-07 §4.3, #3170): tasks in the -07 shape
 * ({@see JmapTaskMapper}) with a read-only `wgw:etag` each.
 * `ids: null` reads every task in every list the caller can see, bounded by
 * maxObjectsInGet. The state is the account state TaskList/get and the push
 * source report.
 */
final class TaskGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly JmapTaskReader $reader,
        private readonly TaskListRepository $taskLists,
    ) {}

    public static function name(): string
    {
        return 'Task/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        $state = $this->taskLists->jmapState($username);
        $lists = $this->reader->lists($username);

        $list = [];
        $notFound = [];
        if ($ids === null) {
            foreach (array_keys($lists) as $taskListId) {
                foreach ($this->reader->tasksInList($username, (string) $taskListId) as $task) {
                    $list[] = $projection->apply($task);
                }
                $this->guardGetAllBound($list);
            }
        } else {
            foreach ($ids as $id) {
                $task = $this->reader->task($username, $id);
                if ($task === null) {
                    $notFound[] = $id;
                } else {
                    $list[] = $projection->apply($task);
                }
            }
        }

        return ['accountId' => $username, 'state' => $state, 'list' => $list, 'notFound' => $notFound];
    }
}
