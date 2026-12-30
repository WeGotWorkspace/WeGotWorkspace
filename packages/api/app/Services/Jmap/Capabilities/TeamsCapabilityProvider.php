<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;

/**
 * Vendor urn:wgw:jmap:teams (#3227): Team rosters and member writes. Teams have no feature
 * gate, so it is always on. An external user's session leaves it out (ExternalUserGate), as
 * the old `/teams/*` routes refused them.
 */
final class TeamsCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::TEAMS;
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
        return JmapCapabilities::teamsAccountCapability();
    }
}
