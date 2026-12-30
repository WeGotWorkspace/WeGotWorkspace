<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityGetMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\AppPasswordType;

/** AppPassword/get (#3229): app passwords of the caller; see {@see AccountSecurityGetMethod}. */
final class AppPasswordGetMethod extends AccountSecurityGetMethod
{
    public function __construct(AppPasswordType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'AppPassword/get';
    }
}
