<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminDirectoryStates;
use App\Services\Jmap\Admin\AdminTeamType;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * `AdminTeam` (#3230): the state AdminTeam/get hands out, a digest of every record. Only an
 * admin's Session has the admin capability, so nobody else is served the type.
 */
final class AdminTeamsPushSource extends AbstractPushSource
{
    public function __construct(
        private readonly AdminTeamType $type,
        private readonly AdminDirectoryStates $states,
    ) {}

    public function name(): string
    {
        return 'adminteams';
    }

    public function types(): array
    {
        return ['AdminTeam'];
    }

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->states->stateOf($this->type->records()));
    }

    public function stateSource(): string
    {
        return 'a digest of every AdminTeam record (admins only)';
    }

    public function note(): string
    {
        return 'WGW type on urn:wgw:jmap:admin (#3230); the admin page reads AdminTeam/query + get again';
    }
}
