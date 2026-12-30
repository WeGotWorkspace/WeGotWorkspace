<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;

/**
 * Vendor urn:wgw:jmap:fileshare (#3223), gated by the same files_enabled setting as
 * FileNode. External users keep it, as they kept the share routes: what they may do is
 * decided per call, exactly as before (`FileShare/searchPrincipals` and
 * `FileShare/byPrincipal` refuse them, as `wgw.not-external` did).
 */
final class FileShareCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::FILESHARE;
    }

    public function isEnabled(): bool
    {
        return (bool) (WgwSettings::normalized()[WgwSettings::FILES_ENABLED] ?? true);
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
