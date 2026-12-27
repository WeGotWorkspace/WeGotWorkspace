<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Tasks\JmapTaskMapper;
use App\Services\Tasks\JmapTaskReader;

/**
 * Task/get (draft-ietf-jmap-tasks-07 §4.3, #3170): tasks in the -07 shape
 * ({@see JmapTaskMapper}) with a per-task `state`.
 * `ids: null` reads every task in every list the caller can see, bounded by
 * maxObjectsInGet. The state is the account state TaskList/get and the push
 * source report.
 */
final class TaskGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly JmapTaskReader $reader) {}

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
        $lists = $this->reader->lists($username);
        $state = JmapAccountStateCodec::compose($this->reader->tokens($lists));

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
