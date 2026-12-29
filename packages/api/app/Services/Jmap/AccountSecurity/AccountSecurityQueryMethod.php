<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `Foo/query` of an account-security type (#3229): the ids in the type's one
 * fixed order (newest first), paged with `position`/`limit`, with `total`
 * (the paging rule of #3134). No filter, no sort. The query state is the
 * type's state. `Foo/queryChanges` always answers `cannotCalculateChanges`
 * (`canCalculateChanges: false`), so a client runs the query again when the
 * state moves.
 */
abstract class AccountSecurityQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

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
        $this->queryFilter($args, []);
        $this->rejectQuerySort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $records = $this->type->records($username, false);
        $ids = array_map(static fn (array $record): string => (string) $record['id'], $records);

        return $this->queryResponse(
            $username,
            $this->states->handOut($this->type, $username, $records),
            $ids,
            $position,
            $limit,
        );
    }
}
