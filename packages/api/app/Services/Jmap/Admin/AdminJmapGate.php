<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Auth\AdminRoleResolver;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;

/**
 * Who may use urn:wgw:jmap:admin: an organization admin (`users.is_admin`), never an external
 * user. The same people the REST admin routes let in (`wgw.role:admin`, `wgw.not-external`).
 * A Team admin is a member here. Read from the database on each request, so a removed role
 * takes the capability away at once.
 */
final class AdminJmapGate
{
    public function __construct(
        private readonly AdminRoleResolver $admins,
        private readonly ExternalUserGate $external,
    ) {}

    public function allows(string $username): bool
    {
        return $this->admins->isAdmin($username) && ! $this->external->isExternal($username);
    }

    /**
     * Capabilities this user's Session leaves out, and `using` refuses: the external user's
     * set (Epic #2840), plus the admin capability for anyone not an admin.
     *
     * @return list<string>
     */
    public function excludedJmapCapabilities(string $username): array
    {
        $excluded = $this->external->excludedJmapCapabilities($username);
        if (! $this->allows($username)) {
            $excluded[] = JmapCapabilities::ADMIN;
        }

        return $excluded;
    }
}
