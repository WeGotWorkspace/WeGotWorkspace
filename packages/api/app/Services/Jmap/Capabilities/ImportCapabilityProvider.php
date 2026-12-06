<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;

/**
 * urn:wgw:jmap:import (#2388): one resumable import job per account, imported
 * in steps within the step budget. The domain gates (contacts enabled, a
 * writable target) are checked per job, not here.
 */
final class ImportCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::IMPORT;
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
        return JmapCapabilities::importAccountCapability();
    }
}
