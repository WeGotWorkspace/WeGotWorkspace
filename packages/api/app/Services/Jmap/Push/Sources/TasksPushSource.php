<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CollectionKind;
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
        return PushState::same((string) $this->taskLists->changesOf($context->instances(CollectionKind::TaskList), null)['newState']);
    }

    public function stateSource(): string
    {
        return 'task list instances + synctokens (`TaskListRepository`)';
    }

    public function note(): string
    {
        return 'no JMAP type today. Use the type names from the JMAP Tasks draft, so a later JMAP Tasks surface can keep them.';
    }
}
