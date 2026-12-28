<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\User;
use App\Services\Jmap\AccountSecurity\AccountSecuritySetMethod;
use App\Services\Jmap\AccountSecurity\AccountSecurityStates;
use App\Services\Jmap\AccountSecurity\McpGrantType;
use App\Services\Mcp\McpGrantService;

/**
 * McpGrant/set (#3229): destroy disconnects an AI assistant at once: its
 * access and refresh tokens are revoked and the consent record forgotten.
 * A grant is created on the consent page, never here.
 */
final class McpGrantSetMethod extends AccountSecuritySetMethod
{
    public function __construct(
        McpGrantType $type,
        AccountSecurityStates $states,
        private readonly McpGrantService $grants,
    ) {
        parent::__construct($type, $states);
    }

    public static function name(): string
    {
        return 'McpGrant/set';
    }

    protected function destroy(string $username, string $id): bool
    {
        if (preg_match('/^[A-Za-z0-9-]+$/', $id) !== 1) {
            return false;
        }
        $user = User::query()->where('username', $username)->first();

        return $user instanceof User && $this->grants->revoke($user, $id);
    }
}
