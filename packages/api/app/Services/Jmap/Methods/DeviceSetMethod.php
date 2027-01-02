<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Jmap\AccountSecurity\AccountSecuritySetMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\DeviceType;
use App\Services\Native\NativeDeviceSessions;

/**
 * Device/set (#3229): destroy signs one device out at once, its access token
 * included (the bearer check refuses a token whose family is revoked).
 * A device is created by signing in on it, never here.
 */
final class DeviceSetMethod extends AccountSecuritySetMethod
{
    public function __construct(
        DeviceType $type,
        AccountSecurityStates $states,
        private readonly NativeDeviceSessions $devices,
    ) {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'Device/set';
    }

    protected function destroy(string $username, string $id): bool
    {
        if (preg_match('/^[0-9A-Za-z]{26}$/', $id) !== 1) {
            return false;
        }
        try {
            $this->devices->revoke($username, $id);
        } catch (ApiHttpException) {
            return false;
        }

        return true;
    }
}
