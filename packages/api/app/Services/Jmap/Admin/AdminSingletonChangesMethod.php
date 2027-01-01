<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `{Type}/changes` of an admin singleton. The state is a digest of the one object, so any
 * other state than the current one means `singleton` was updated; it is never created or
 * destroyed. updatedProperties is null: the digest does not say which property moved.
 */
abstract class AdminSingletonChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(
        private readonly AdminAccess $access,
        private readonly AdminSingletonSource $source,
    ) {}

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
        $sinceState = $this->sinceState($args);
        $current = AdminStates::ofSingleton($this->source);

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => $current,
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => $sinceState === $current ? [] : [AdminSingletonSource::SINGLETON_ID],
            'destroyed' => [],
            'updatedProperties' => null,
        ];
    }
}
