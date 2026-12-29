<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Jmap\Admin\AdminSettingsSource;
use App\Services\Jmap\Admin\AdminStates;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

final class AdminSettingsPushSource extends AbstractPushSource
{
    public function __construct(private readonly AdminSettingsSource $settings) {}

    public function name(): string
    {
        return 'adminsettings';
    }

    public function types(): array
    {
        return ['AdminSettings'];
    }

    public function capability(): string
    {
        return JmapCapabilities::ADMIN;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same(AdminStates::ofSingleton($this->settings));
    }

    public function stateSource(): string
    {
        return 'a digest of the `AdminSettings` object, the same read as `AdminSettings/get`; admins only';
    }

    public function note(): string
    {
        return 'WGW type for the instance settings (#3231); the admin page reads `AdminSettings/get` again.';
    }
}
