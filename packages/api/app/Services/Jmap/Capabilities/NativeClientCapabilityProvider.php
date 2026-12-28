<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Support\NativeContract;
use App\Support\WgwSettings;

/**
 * https://wegotworkspace.org/jmap/native-client: the contract version the native client WeGotDrive checks on every Session. Methodless; gated with the filenode domain, the only one that client uses.
 */
final class NativeClientCapabilityProvider implements JmapMethodlessCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::NATIVE_CLIENT;
    }

    public function isEnabled(): bool
    {
        return (bool) (WgwSettings::normalized()[WgwSettings::FILES_ENABLED] ?? true);
    }

    public function sessionCapability(): object
    {
        return (object) NativeContract::versions();
    }

    public function accountCapability(): array
    {
        return [];
    }
}
