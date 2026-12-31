<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Auth\AppPasswordService;
use App\Services\Guest\ExternalUserGate;
use App\Services\Jmap\JmapCapabilities;

/**
 * urn:wgw:jmap:account-security (#3229): AppPassword, Device and McpGrant,
 * the caller's own credentials as the security settings list them. Always on;
 * invited guests (Epic #2840) do not get it, as they did not get the REST
 * routes ({@see ExternalUserGate}).
 */
final class AccountSecurityCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function urn(): string
    {
        return JmapCapabilities::ACCOUNT_SECURITY;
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
        return ['maxAppPasswords' => AppPasswordService::MAX_ACTIVE];
    }
}
