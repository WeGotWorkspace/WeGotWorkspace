<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;

/**
 * urn:wgw:jmap:versions (#3225): version history of text files, gated by
 * files_enabled like Drive. Invited guests keep it: history is checked per
 * file (edit access, never a share-link guest), as the REST routes did.
 */
final class VersionsCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::VERSIONS;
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
        return JmapCapabilities::versionsAccountCapability();
    }
}
