<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityQueryMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\AppPasswordType;

/** AppPassword/query (#3229): app passwords of the caller; see {@see AccountSecurityQueryMethod}. */
final class AppPasswordQueryMethod extends AccountSecurityQueryMethod
{
    public function __construct(AppPasswordType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'AppPassword/query';
    }
}
