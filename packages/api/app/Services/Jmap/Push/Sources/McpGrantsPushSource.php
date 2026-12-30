<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\McpGrantType;

/** McpGrant (#3229): see {@see AccountSecurityPushSource}. */
final class McpGrantsPushSource extends AccountSecurityPushSource
{
    public function __construct(McpGrantType $type, AccountSecurityStates $states)
    {
        parent::__construct($type, $states);
    }

    public function types(): array
    {
        return ['McpGrant'];
    }

    public function name(): string
    {
        return 'mcpgrants';
    }

    public function stateSource(): string
    {
        return "a digest of the user's active MCP grants, without their last calls";
    }

    public function note(): string
    {
        return 'the AI assistants the user connected; Settings → AI assistants reads the list again';
    }
}
