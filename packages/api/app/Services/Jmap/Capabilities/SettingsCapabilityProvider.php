<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;

/**
 * Vendor urn:wgw:jmap:settings (#3221): the caller's own `UserSettings`. No feature gate:
 * every signed-in user, invited guests included, reads their own profile; the account object
 * names the push type that wakes it.
 */
final class SettingsCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::SETTINGS;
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
        return ['pushType' => 'UserSettings'];
    }
}
