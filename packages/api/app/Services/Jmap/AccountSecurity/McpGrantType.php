<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Models\User;
use App\Services\Mcp\McpGrantService;

/**
 * McpGrant: the AI assistants the caller connected over MCP, one per OAuth
 * client, newest first (#3229). The id is the OAuth client id. The consent
 * record keeps the browser user agent and the time, no IP address.
 */
final class McpGrantType implements AccountSecurityType
{
    public function __construct(private readonly McpGrantService $grants) {}

    public function name(): string
    {
        return 'McpGrant';
    }

    public function records(string $username, bool $withUsage): array
    {
        $user = User::query()->where('username', $username)->first();
        if (! $user instanceof User) {
            return [];
        }

        return array_map(
            static fn (array $grant): array => ['id' => $grant['clientId']] + $grant,
            $this->grants->listForUser($user, $withUsage),
        );
    }

    public function volatileProperties(): array
    {
        return ['lastUsedAt', 'shareCalls'];
    }
}
