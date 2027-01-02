<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

/**
 * AdminUser (#3230): every account of the site, by username. `teamIds` is the set of Teams
 * the user is a member of; `mfaEnabled` is whether two-factor sign-in is on.
 */
final class AdminUserType implements AdminDirectoryType
{
    public function __construct(private readonly AdminDirectoryRecords $records) {}

    public function name(): string
    {
        return 'AdminUser';
    }

    public function records(): array
    {
        return $this->records->users();
    }

    public function idSetProperties(): array
    {
        return ['teamIds'];
    }
}
