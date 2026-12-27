<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

/**
 * A capability whose account-level object depends on the account, such as
 * Tasks' `mayCreateTaskList`, which is false for an invited guest. The Session
 * asks {@see accountCapabilityFor()} for the signed-in account; without an
 * account it falls back to {@see JmapCapabilityProviderInterface::accountCapability()}.
 */
interface JmapAccountCapabilityProviderInterface extends JmapCapabilityProviderInterface
{
    /**
     * @return array<string, mixed>
     */
    public function accountCapabilityFor(string $accountId): array;
}
