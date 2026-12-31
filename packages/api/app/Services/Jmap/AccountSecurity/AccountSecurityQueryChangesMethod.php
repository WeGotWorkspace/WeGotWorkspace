<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `Foo/queryChanges` of an account-security type (#3229). The query answers
 * `canCalculateChanges: false` (RFC 8620 §5.6), so this is always
 * cannotCalculateChanges: the lists are a page or two, and running the query
 * again costs what a diff would.
 */
abstract class AccountSecurityQueryChangesMethod implements JmapMethodInterface
{
    public static function capability(): string
    {
        return JmapCapabilities::ACCOUNT_SECURITY;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        if (! is_string($args['sinceQueryState'] ?? null)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }

        throw new JmapMethodException('cannotCalculateChanges', 'Run the query again.');
    }
}
