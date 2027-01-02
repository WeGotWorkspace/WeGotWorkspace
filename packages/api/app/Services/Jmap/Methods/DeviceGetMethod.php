<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityGetMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\DeviceType;

/** Device/get (#3229): signed-in devices of the caller; see {@see AccountSecurityGetMethod}. */
final class DeviceGetMethod extends AccountSecurityGetMethod
{
    public function __construct(DeviceType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'Device/get';
    }
}
