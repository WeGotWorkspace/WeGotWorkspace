<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityQueryMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\McpGrantType;

/** McpGrant/query (#3229): AI assistant grants of the caller; see {@see AccountSecurityQueryMethod}. */
final class McpGrantQueryMethod extends AccountSecurityQueryMethod
{
    public function __construct(McpGrantType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'McpGrant/query';
    }
}
