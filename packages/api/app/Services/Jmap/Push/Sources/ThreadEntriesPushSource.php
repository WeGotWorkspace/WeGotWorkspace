<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Threads\Jmap\ThreadEntryAccountState;

/**
 * `ThreadEntry` (#2581, #3224) carries the state ThreadEntry/get returns ({@see ThreadEntryAccountState}):
 * the newest change in every task list, Docs pool and Docs share root the user can read. Every comment,
 * reply, edit, reaction or removal there moves it; a write the user cannot read never does.
 */
final class ThreadEntriesPushSource extends AbstractPushSource
{
    public function __construct(private readonly ThreadEntryAccountState $threadEntries) {}

    public function name(): string
    {
        return 'threads';
    }

    public function types(): array
    {
        return ['ThreadEntry'];
    }

    public function capability(): string
    {
        return JmapCapabilities::THREADS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->threadEntries->state($context->username, $context->fileRoots()['roots']));
    }

    public function stateSource(): string
    {
        return '`ThreadEntry/get` state: the newest thread change per task list, Docs pool and Docs share root the user can read';
    }

    public function note(): string
    {
        return 'JMAP type (#2581, #3224); an open thread calls `ThreadEntry/queryChanges`';
    }
}
