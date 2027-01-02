<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\AccountSecurity\AccountSecurityGetMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\McpGrantType;

/** McpGrant/get (#3229): AI assistant grants of the caller; see {@see AccountSecurityGetMethod}. */
final class McpGrantGetMethod extends AccountSecurityGetMethod
{
    public function __construct(McpGrantType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'McpGrant/get';
    }
}
