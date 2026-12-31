<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityQueryMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\DeviceType;

/** Device/query (#3229): signed-in devices of the caller; see {@see AccountSecurityQueryMethod}. */
final class DeviceQueryMethod extends AccountSecurityQueryMethod
{
    public function __construct(DeviceType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'Device/query';
    }
}
