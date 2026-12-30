<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Tasks\JmapTaskQuery;
use App\Services\Tasks\JmapTaskReader;
use App\Services\Tasks\TaskListRepository;

/**
 * Task/query (draft-ietf-jmap-tasks-07 §4.8, #3170): the filters and sorts of
 * {@see JmapTaskQuery}. A FilterOperator is refused (`unsupportedFilter`), and
 * so is `expandRecurrences: true` (`invalidArguments`): the app does not
 * expand recurring tasks. queryState is the account state; changes to a
 * query are not tracked (canCalculateChanges false).
 *
 * Filters, sorts and the window run on the stored query index (#3304), so a
 * page does not parse every task; a `title` or `text` filter reads the tasks.
 */
final class TaskQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly JmapTaskReader $reader,
        private readonly TaskListRepository $taskLists,
    ) {}

    public static function name(): string
    {
        return 'Task/query';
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
        $filter = $this->queryFilter($args, JmapTaskQuery::FILTERS);
        if (($args['expandRecurrences'] ?? false) !== false) {
            throw new JmapMethodException('invalidArguments', 'expandRecurrences is not supported for tasks.');
        }
        $query = JmapTaskQuery::fromArgs($args, $filter);
        [$position, $limit] = $this->queryWindowArguments($args);

        $queryState = $this->taskLists->jmapState($username);
        $lists = $this->reader->lists($username);
        $listIds = isset($filter['inTaskList']) ? array_intersect([$filter['inTaskList']], array_keys($lists)) : array_keys($lists);

        if ($query->readsText()) {
            // A title or text search reads the tasks: the index holds no task text.
            $tasks = [];
            foreach ($listIds as $taskListId) {
                array_push($tasks, ...$this->reader->tasksInList($username, (string) $taskListId));
            }

            return $this->queryResponse($username, $queryState, $query->ids($tasks), $position, $limit);
        }

        $indexed = [];
        foreach ($listIds as $taskListId) {
            array_push($indexed, ...$this->reader->queryTasksInList($username, (string) $taskListId));
        }
        $response = $this->queryResponse($username, $queryState, $query->ids(array_column($indexed, 'task')), $position, $limit);
        // Only the ids on the page are handed out, so only theirs get a state row.
        $restById = array_column(array_column($indexed, 'rest'), null, 'id');
        $this->reader->recordHandedOut($username, array_values(array_intersect_key($restById, array_flip($response['ids']))));

        return $response;
    }
}
