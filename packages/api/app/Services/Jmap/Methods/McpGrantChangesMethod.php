<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityChangesMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\McpGrantType;

/** McpGrant/changes (#3229): AI assistant grants of the caller; see {@see AccountSecurityChangesMethod}. */
final class McpGrantChangesMethod extends AccountSecurityChangesMethod
{
    public function __construct(McpGrantType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'McpGrant/changes';
    }
}
