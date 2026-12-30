<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;

/**
 * Who may use urn:wgw:jmap:admin: an organization admin (`users.is_admin`), never an external
 * user, and only on a token that carries the admin role: a native device token is always
 * `user` and never gets it. The same people the REST admin routes let in (`wgw.role:admin`,
 * `wgw.not-external`).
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
        return $this->tokenMayAdminister() && $this->admins->isAdmin($username) && ! $this->external->isExternal($username);
    }

    /**
     * The role on the request's token. Outside an HTTP request (no principal) there is no token
     * to narrow the check.
     */
    private function tokenMayAdminister(): bool
    {
        $principal = request()->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);

        return ! is_array($principal) || ($principal['role'] ?? null) === 'admin';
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
