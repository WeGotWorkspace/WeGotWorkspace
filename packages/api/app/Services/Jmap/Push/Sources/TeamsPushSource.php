<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Teams\TeamObjects;

final class TeamsPushSource extends AbstractPushSource
{
    public function __construct(private readonly TeamObjects $teams) {}

    public function name(): string
    {
        return 'teams';
    }

    public function types(): array
    {
        return ['Team'];
    }

    public function capability(): string
    {
        return JmapCapabilities::TEAMS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->teams->state($context->username));
    }

    public function stateSource(): string
    {
        return 'group principal id + a digest of the name, members and roles the user reads, per Team they are in (JMAP account state)';
    }

    public function note(): string
    {
        return 'WGW type for Team rosters (#3227): the value `Team/get` and `Team/changes` return. Joining, leaving, a member added or removed, a team admin appointed or dismissed, a rename and a member\'s name change all move it. Advertised as `pushType` on the teams capability.';
    }
}
