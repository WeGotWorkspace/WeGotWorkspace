<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Tasks\TaskListRepository;

/**
 * TaskList/get (draft-ietf-jmap-tasks-07 §3.1): TaskListRepository::list() in the
 * -07 TaskList shape (TaskListRightsMapper), with the account state over the task
 * list synctokens, the same state Task/* and the `TaskList`/`Task` push answer.
 */
final class TaskListGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly TaskListRepository $taskLists) {}

    public static function name(): string
    {
        return 'TaskList/get';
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
        $ids = $this->requestedIds($args);
        // list() provisions the Inbox first, so the state is read after it.
        $all = array_values(array_map(TaskListRightsMapper::toJmap(...), $this->taskLists->list($username)['list']));
        $state = $this->taskLists->jmapState($username);

        $notFound = [];
        if ($ids === null) {
            $this->guardGetAllBound($all);
            $list = $all;
        } else {
            $byId = [];
            foreach ($all as $taskList) {
                $byId[$taskList['id']] = $taskList;
            }
            $list = [];
            foreach ($ids as $id) {
                if (isset($byId[$id])) {
                    $list[] = $byId[$id];
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $username,
            'state' => $state,
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
