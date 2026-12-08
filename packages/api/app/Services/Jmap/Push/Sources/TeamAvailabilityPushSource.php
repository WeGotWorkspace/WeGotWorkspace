<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\Availability\TeamAvailabilityPushState;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class TeamAvailabilityPushSource extends AbstractPushSource
{
    public function __construct(private readonly TeamAvailabilityPushState $availability) {}

    public function name(): string
    {
        return 'teamavailability';
    }

    public function types(): array
    {
        return ['TeamAvailability'];
    }

    public function capability(): string
    {
        return JmapCapabilities::AVAILABILITY;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->availability->stateFor($context->username));
    }

    public function stateSource(): string
    {
        return 'one hash over the colleagues the user may see (shared Team, switch on), their settings and the sync tokens of the calendars that count towards their busy time';
    }

    public function note(): string
    {
        return 'WGW type for colleagues\' availability (#2520); Calendar pulls `TeamMember/get` and `TeamMember/getAvailability` once per ring. Advertised as `pushType` on the availability capability.';
    }
}
