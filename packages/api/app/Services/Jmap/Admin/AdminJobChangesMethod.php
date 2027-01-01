<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * AdminJob/changes (urn:wgw:jmap:admin, #3231): the jobs whose state moved since `sinceState`.
 * The two jobs always exist, so they are only ever `updated`.
 */
final class AdminJobChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminJobs $jobs,
    ) {}

    public static function name(): string
    {
        return 'AdminJob/changes';
    }

    public static function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $this->access->assert($username);
        $since = $this->sinceState($args);

        return [
            'accountId' => $username,
            'oldState' => $since,
            'newState' => $this->jobs->state(),
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => $this->jobs->changedSince($since),
            'destroyed' => [],
            'updatedProperties' => null,
        ];
    }
}
