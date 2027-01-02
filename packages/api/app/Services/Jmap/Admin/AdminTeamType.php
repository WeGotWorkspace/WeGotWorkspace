<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * AdminTeam (#3230): every Team of the site, by slug. `memberIds` is the set of members;
 * `teamAdminIds` (read-only here, a Team admin appoints them) the team admins;
 * `projectCount` the Projects that go with the Team when it is destroyed.
 */
final class AdminTeamType implements AdminDirectoryType
{
    public function __construct(private readonly AdminDirectoryRecords $records) {}

    public function name(): string
    {
        return 'AdminTeam';
    }

    public function records(): array
    {
        return $this->records->teams();
    }

    public function idSetProperties(): array
    {
        return ['memberIds', 'teamAdminIds'];
    }
}
