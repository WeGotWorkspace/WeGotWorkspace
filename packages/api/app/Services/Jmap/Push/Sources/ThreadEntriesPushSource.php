<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Threads\ThreadEntryPushState;

/**
 * `ThreadEntry` (#2581) hashes `max(thread_index.modseq)` per scope the user can read, over every
 * registered thread subject type ({@see ThreadEntryPushState}); tasks ring for every readable list.
 */
final class ThreadEntriesPushSource extends AbstractPushSource
{
    public function __construct(private readonly ThreadEntryPushState $threadEntries) {}

    public function name(): string
    {
        return 'threads';
    }

    public function types(): array
    {
        return ['ThreadEntry'];
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->threadEntries->stateFor($context->username));
    }

    public function stateSource(): string
    {
        return 'the newest thread change per scope the user can read, over every thread subject type';
    }

    public function note(): string
    {
        return 'WGW type (#2581); an open thread pulls its new entries';
    }
}
