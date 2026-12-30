<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityChangesMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\DeviceType;

/** Device/changes (#3229): signed-in devices of the caller; see {@see AccountSecurityChangesMethod}. */
final class DeviceChangesMethod extends AccountSecurityChangesMethod
{
    public function __construct(DeviceType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'Device/changes';
    }
}
