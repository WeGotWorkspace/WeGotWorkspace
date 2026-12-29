<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Settings\UserSettingsReader;

/**
 * UserSettings/changes (urn:wgw:jmap:settings, #3221). The state is a digest of the one
 * object, so any other state than the current one means the singleton was updated; it is
 * never created or destroyed. updatedProperties is null: the digest does not say which moved.
 */
final class UserSettingsChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly UserSettingsReader $settings) {}

    public static function name(): string
    {
        return 'UserSettings/changes';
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
        $sinceState = $this->sinceState($args);
        $current = $this->settings->state($username);

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => $current,
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => $sinceState === $current ? [] : [UserSettingsReader::SINGLETON_ID],
            'destroyed' => [],
            'updatedProperties' => null,
        ];
    }
}
