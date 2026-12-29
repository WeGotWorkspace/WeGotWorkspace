<?php

declare(strict_types=1);

namespace App\Services\Jmap\Admin;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Jmap\Methods\JmapMethodInterface;

/**
 * `{Type}/get` of an admin singleton: the one object with the id `singleton`; any other id is
 * `notFound`. Admins only.
 */
abstract class AdminSingletonGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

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
        $ids = $this->requestedIds($args);
        $read = $this->source->read();
        $object = ['id' => AdminSingletonSource::SINGLETON_ID] + $read;

        $list = [$object];
        $notFound = [];
        if ($ids !== null) {
            $list = in_array(AdminSingletonSource::SINGLETON_ID, $ids, true) ? [$object] : [];
            $notFound = array_values(array_diff($ids, [AdminSingletonSource::SINGLETON_ID]));
        }

        return [
            'accountId' => $username,
            'state' => AdminStates::digest($read),
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
