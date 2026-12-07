<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Rtc\Signaling\RtcRoomPushState;

/**
 * `RtcRoom` (#2294) is the doorbell for signaling rooms where the user has a live peer
 * ({@see RtcRoomPushState}); heartbeats (`seen_at`) do not move it.
 */
final class RtcRoomsPushSource extends AbstractPushSource
{
    public function __construct(private readonly RtcRoomPushState $rtcRooms) {}

    public function name(): string
    {
        return 'rtcrooms';
    }

    public function types(): array
    {
        return ['RtcRoom'];
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->rtcRooms->stateFor($context->username));
    }

    public function stateSource(): string
    {
        return 'roster signature and newest message per signaling room where the user has a live peer (below)';
    }

    public function note(): string
    {
        return 'WGW type (#2294); the user\'s rooms poll their mailbox once';
    }
}
