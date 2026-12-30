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
        return $this->tokenMayAdminister($username) && $this->admins->isAdmin($username) && ! $this->external->isExternal($username);
    }

    /**
     * The role on the request's token, when that token is `$username`'s own. Outside an HTTP
     * request (no principal) there is no token to narrow the check, and neither is there when
     * the request is someone else's: a write by one user resolves the push states of others,
     * and the writer's token says nothing about theirs.
     */
    private function tokenMayAdminister(string $username): bool
    {
        $principal = request()->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if (! is_array($principal) || strtolower((string) ($principal['username'] ?? '')) !== strtolower($username)) {
            return true;
        }

        return ($principal['role'] ?? null) === 'admin';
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
