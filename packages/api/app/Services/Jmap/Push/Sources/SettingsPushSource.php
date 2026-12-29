<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;
use App\Services\Settings\UserSettingsReader;

final class SettingsPushSource extends AbstractPushSource
{
    public function __construct(private readonly UserSettingsReader $settings) {}

    public function name(): string
    {
        return 'settings';
    }

    public function types(): array
    {
        return ['UserSettings'];
    }

    public function capability(): string
    {
        return JmapCapabilities::SETTINGS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->settings->state($context->username));
    }

    public function stateSource(): string
    {
        return 'a digest of the user\'s own `UserSettings` object (profile, Teams, roles, two-factor status), the same read as `UserSettings/get`';
    }

    public function note(): string
    {
        return 'WGW type for the caller\'s profile and settings (#3221); the client reads `UserSettings/get` again. A Team join, a role change or a profile save in another tab moves it.';
    }
}
