<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;

/**
 * urn:wgw:jmap:admin (Epic #3216): what the organization admin manages. Always on here; a
 * Session that is not an admin's leaves it out ({@see ExternalUserGate::excludedJmapCapabilities()}),
 * and every admin method checks the role again.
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
