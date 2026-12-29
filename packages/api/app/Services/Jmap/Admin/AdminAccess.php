<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Jmap\JmapMethodException;

/**
 * Who may use urn:wgw:jmap:admin (Epic #3216): the organization admin, the same check as the
 * `wgw.role:admin` middleware of the REST admin routes. The signed-in principal must carry the
 * admin role, and the user must still be an admin now, so a demotion counts at once.
 */
final class AdminAccess
{
    public function __construct(private readonly AdminRoleResolver $roles) {}

    public function isAdmin(string $username): bool
    {
        $principal = request()->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if (is_array($principal) && (($principal['username'] ?? null) !== $username || ($principal['role'] ?? null) !== 'admin')) {
            return false;
        }

        return $this->roles->isAdmin($username);
    }

    /** Refuses the whole call with `forbidden` (RFC 8620 §3.6.2) for anyone else. */
    public function assertAdmin(string $username): void
    {
        if (! $this->isAdmin($username)) {
            throw new JmapMethodException('forbidden', 'Only an organization admin may do this.');
        }
    }
}
