<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Settings\UserSettingsReader;

/**
 * UserSettings/get (urn:wgw:jmap:settings, #3221): the caller's own profile and account
 * settings as one object with the id `singleton`, like RFC 8621 VacationResponse. Any other
 * id is `notFound`; there is no way to read another user's settings.
 */
final class UserSettingsGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(private readonly UserSettingsReader $settings) {}

    public static function name(): string
    {
        return 'UserSettings/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::SETTINGS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $ids = $this->requestedIds($args);
        $object = $this->settings->forUsername($username);

        $list = [$object];
        $notFound = [];
        if ($ids !== null) {
            $list = [];
            foreach ($ids as $id) {
                if ($id === UserSettingsReader::SINGLETON_ID) {
                    $list = [$object];
                } else {
                    $notFound[] = $id;
                }
            }
        }

        return [
            'accountId' => $username,
            'state' => UserSettingsReader::stateOf($object),
            'list' => $this->projectProperties($list, $args),
            'notFound' => $notFound,
        ];
    }
}
