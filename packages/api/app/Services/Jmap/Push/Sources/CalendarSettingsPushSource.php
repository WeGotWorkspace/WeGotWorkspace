<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * The user's calendar settings singletons (#3228): working hours, availability
 * settings and the reply mailbox share one state, the one their `/get` returns.
 */
final class CalendarSettingsPushSource extends AbstractPushSource
{
    public function __construct(private readonly CalendarSettingsObjects $settings) {}

    public function name(): string
    {
        return 'calendarsettings';
    }

    public function types(): array
    {
        return ['WorkingHours', 'AvailabilitySettings', 'CalendarReplyMailbox'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CALENDAR_SETTINGS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->settings->state($context->username));
    }

    public function stateSource(): string
    {
        return 'a hash over the three settings objects of the user';
    }

    public function note(): string
    {
        return 'WGW types for calendar settings (#3228); an open settings pane pulls its singleton once per ring.';
    }
}
