<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapAccountStateCodec;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Tasks\TaskListRepository;
use App\Support\WgwSettings;

final class TasksPushSource extends AbstractPushSource
{
    public function __construct(private readonly TaskListRepository $taskLists) {}

    public function name(): string
    {
        return 'tasks';
    }

    public function types(): array
    {
        return ['Task', 'TaskList'];
    }

    public function capability(): string
    {
        return JmapCapabilities::TASKS;
    }

    public function enabled(): bool
    {
        return (bool) (WgwSettings::normalized()[WgwSettings::TASKS_ENABLED] ?? true);
    }

    public function calDavKind(): CollectionKind
    {
        return CollectionKind::TaskList;
    }

    public function state(PushStateContext $context): PushState
    {
        // The JMAP account state of TaskList and Task (#3170); REST `tasklists/changes` gives the same string.
        return PushState::same(JmapAccountStateCodec::compose(
            $this->taskLists->syncTokensFor($context->instances(CollectionKind::TaskList)),
        ));
    }

    public function stateSource(): string
    {
        return 'task list instances + synctokens (JMAP account state)';
    }

    public function note(): string
    {
        return 'JMAP Tasks (draft-ietf-jmap-tasks-07). `TaskList` and `Task` share one account state: the value `TaskList/get`, `Task/get` and `Task/changes` return.';
    }
}
