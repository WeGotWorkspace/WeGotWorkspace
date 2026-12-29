<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\Admin\AdminAccess;
use App\Services\Jmap\JmapCapabilities;

/**
 * Vendor urn:wgw:jmap:admin (Epic #3216): instance administration. No feature gate; the
 * Session of anyone who is not an admin leaves it out, and every admin method checks the
 * role again ({@see AdminAccess}).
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
