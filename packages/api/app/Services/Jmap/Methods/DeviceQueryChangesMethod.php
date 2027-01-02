<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityQueryChangesMethod;

/** Device/queryChanges (#3229): signed-in devices of the caller; see {@see AccountSecurityQueryChangesMethod}. */
final class DeviceQueryChangesMethod extends AccountSecurityQueryChangesMethod
{
    public static function name(): string
    {
        return 'Device/queryChanges';
    }
}
