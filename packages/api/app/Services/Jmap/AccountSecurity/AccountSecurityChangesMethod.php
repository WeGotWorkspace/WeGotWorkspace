<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `Foo/changes` of an account-security type (#3229): the diff between the
 * stored map of `sinceState` and the records now. The lists are small (at
 * most 50 app passwords), so everything comes in one answer.
 */
abstract class AccountSecurityChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly AccountSecurityType $type,
        private readonly AccountSecurityStates $states,
    ) {}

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
        $since = $this->sinceState($args);
        $records = $this->type->records($username, false);
        $changes = $this->states->changesSince($this->type, $username, $since, $records);
        if ($changes === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        return [
            'accountId' => $username,
            'oldState' => $since,
            'newState' => $this->states->handOut($this->type, $username, $records),
            'hasMoreChanges' => false,
            ...$changes,
        ];
    }
}
