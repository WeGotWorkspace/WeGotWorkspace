<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;
use App\Support\WgwSettings;

/**
 * https://wegotworkspace.org/jmap/filenode-client-modified: `modified` on a FileNode/set create or update becomes the file's modification time. Methodless; gated with the filenode domain.
 */
final class FileNodeClientModifiedCapabilityProvider implements JmapMethodlessCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::FILENODE_CLIENT_MODIFIED;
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
