<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\Admin\AdminJmapGate;
use App\Services\Jmap\JmapCapabilities;

/**
 * urn:wgw:jmap:admin: the organization admin's types (AdminUser and AdminTeam, #3230).
 * Always on for the install; {@see AdminJmapGate} leaves it out of every Session but an
 * admin's, so a member or a Team admin never sees it and `using` refuses it.
 */
final class AdminCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function isEnabled(): bool
    {
        return true;
    }

    public function sessionCapability(): object
    {
        return (object) [];
    }

    public function accountCapability(): array
    {
        return [];
    }
}
