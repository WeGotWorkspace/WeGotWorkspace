<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Docs\DocThreadPushState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * `DocThread` (#2286) composes the Docs thread pools behind the user's file roots
 * ({@see DocThreadPushState}): a share root covers only the threads under it.
 */
final class DocThreadsPushSource extends AbstractPushSource
{
    public function __construct(private readonly DocThreadPushState $docThreads) {}

    public function name(): string
    {
        return 'docthreads';
    }

    public function types(): array
    {
        return ['DocThread'];
    }

    public function capability(): string
    {
        return JmapCapabilities::FILENODE;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->docThreads->stateFor($context->fileRoots()['roots']));
    }

    public function stateSource(): string
    {
        return 'Docs thread pools behind the user\'s Drive roots (below)';
    }

    public function note(): string
    {
        return 'WGW type (#2286); the open document calls `ThreadEntry/queryChanges`';
    }
}
