<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityQueryChangesMethod;

/** McpGrant/queryChanges (#3229): AI assistant grants of the caller; see {@see AccountSecurityQueryChangesMethod}. */
final class McpGrantQueryChangesMethod extends AccountSecurityQueryChangesMethod
{
    public static function name(): string
    {
        return 'McpGrant/queryChanges';
    }
}
