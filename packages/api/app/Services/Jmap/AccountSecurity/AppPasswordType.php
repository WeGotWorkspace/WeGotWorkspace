<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Services\Auth\AppPasswordService;

/**
 * AppPassword: the caller's active app passwords, newest first (#2271, #3229).
 * The secret is never a property: it is in the `created` answer of the
 * `AppPassword/set` that made it, once.
 */
final class AppPasswordType implements AccountSecurityType
{
    public function __construct(private readonly AppPasswordService $appPasswords) {}

    public function name(): string
    {
        return 'AppPassword';
    }

    public function records(string $username, bool $withUsage): array
    {
        return array_map(
            static fn (array $row): array => ['id' => (string) $row['id']] + $row,
            $this->appPasswords->listFor($username),
        );
    }

    public function volatileProperties(): array
    {
        return ['lastUsedAt', 'lastUsedClient'];
    }
}
