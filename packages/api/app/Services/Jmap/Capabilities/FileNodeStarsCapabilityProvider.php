<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;

/**
 * https://wegotworkspace.org/jmap/filenode-stars (#3222): with it in `using`, FileNode/get
 * returns the caller's own `isStarred`, FileNode/set updates it and FileNode/query filters on
 * it. Methodless; gated with the filenode domain. Members only: a guest has no stars, so the
 * guest gateway does not offer it.
 */
final class FileNodeStarsCapabilityProvider implements JmapMethodlessCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::FILENODE_STARS;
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
