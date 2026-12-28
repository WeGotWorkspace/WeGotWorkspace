<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Services\Native\NativeDeviceSessions;

/**
 * Device: the caller's signed-in native clients (#3229), newest first. A
 * device is listed while its refresh family is live, so a sign-out
 * everywhere or an expiry drops it, and moves the state, without a hook.
 */
final class DeviceType implements AccountSecurityType
{
    public function __construct(private readonly NativeDeviceSessions $devices) {}

    public function name(): string
    {
        return 'Device';
    }

    public function records(string $username, bool $withUsage): array
    {
        $records = $this->devices->listFor($username, $this->currentFamily());
        // One fixed order that use does not change: the query state would not tell.
        usort($records, static fn (array $a, array $b): int => [$b['createdAt'], $a['id']] <=> [$a['createdAt'], $b['id']]);

        return $records;
    }

    public function volatileProperties(): array
    {
        return ['lastUsedAt', 'current'];
    }

    /** The refresh family of the caller's own token: a native device's id. */
    private function currentFamily(): ?string
    {
        $principal = request()->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $sid = is_array($principal) ? ($principal['sid'] ?? null) : null;

        return is_string($sid) && $sid !== '' ? $sid : null;
    }
}
