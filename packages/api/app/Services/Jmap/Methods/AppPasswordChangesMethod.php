<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityChangesMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\AppPasswordType;

/** AppPassword/changes (#3229): app passwords of the caller; see {@see AccountSecurityChangesMethod}. */
final class AppPasswordChangesMethod extends AccountSecurityChangesMethod
{
    public function __construct(AppPasswordType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'AppPassword/changes';
    }
}
