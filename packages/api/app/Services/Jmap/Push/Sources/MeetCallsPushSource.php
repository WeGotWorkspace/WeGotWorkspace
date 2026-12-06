<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Meet\MeetCallPushState;

/**
 * `MeetCall` (#2295) is the doorbell for "a call is running in a channel of the caller"
 * ({@see MeetCallPushState}): the set of channels (and DMs) whose room has a joinable peer.
 */
final class MeetCallsPushSource extends AbstractPushSource
{
    public function __construct(private readonly MeetCallPushState $meetCalls) {}

    public function name(): string
    {
        return 'meetcalls';
    }

    public function types(): array
    {
        return ['MeetCall'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CHAT;
    }

    /** The same kind as `chat`: the shared read has it once. */
    public function calDavKind(): CollectionKind
    {
        return CollectionKind::ChatChannel;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->meetCalls->stateFor($context->instances(CollectionKind::ChatChannel)));
    }

    public function stateSource(): string
    {
        return 'the set of the user\'s channel and DM rooms that have a joinable peer (below)';
    }

    public function note(): string
    {
        return 'WGW type (#2295); Meet chat reads room status once';
    }
}
