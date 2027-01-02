<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityQueryChangesMethod;

/** AppPassword/queryChanges (#3229): app passwords of the caller; see {@see AccountSecurityQueryChangesMethod}. */
final class AppPasswordQueryChangesMethod extends AccountSecurityQueryChangesMethod
{
    public static function name(): string
    {
        return 'AppPassword/queryChanges';
    }
}
