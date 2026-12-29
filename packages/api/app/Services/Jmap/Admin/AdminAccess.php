<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Auth\AdminRoleResolver;
use App\Services\Jmap\JmapMethodException;

/**
 * The role check of every urn:wgw:jmap:admin method. The Session of a member already leaves
 * the capability out; this is the second lock, so a method never trusts `using` alone.
 */
final class AdminAccess
{
    public function __construct(private readonly AdminRoleResolver $admins) {}

    public function assert(string $username): void
    {
        if (! $this->admins->isAdmin($username)) {
            throw new JmapMethodException('forbidden', 'Only an administrator can use this.');
        }
    }
}
