<?php

declare(strict_types=1);

namespace App\Services\Jmap\AccountSecurity;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `Foo/get` of an account-security type (#3229). Only the caller's own records
 * exist: an id of someone else is notFound, the same as an unknown one.
 */
abstract class AccountSecurityGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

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
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        $records = $this->type->records($username, true);
        $state = $this->states->handOut($this->type, $username, $records);

        $byId = [];
        foreach ($records as $record) {
            $byId[(string) $record['id']] = $record;
        }
        if ($ids === null) {
            $this->guardGetAllBound($records);
        }
        $wanted = $ids ?? array_keys($byId);
        $list = [];
        $notFound = [];
        foreach ($wanted as $id) {
            $id = (string) $id;
            if (isset($byId[$id])) {
                $list[] = $projection->apply($byId[$id]);
            } else {
                $notFound[] = $id;
            }
        }

        return [
            'accountId' => $username,
            'state' => $state,
            'list' => $list,
            'notFound' => $notFound,
        ];
    }
}
