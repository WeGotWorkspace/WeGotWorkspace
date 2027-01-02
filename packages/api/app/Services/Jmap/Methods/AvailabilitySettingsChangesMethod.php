<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\Methods\Concerns\ServesCalendarSetting;

/**
 * AvailabilitySettings/changes (#3228): the user's Team availability settings: switch, Teams and per-calendar choices.
 */
final class AvailabilitySettingsChangesMethod implements JmapMethodInterface
{
    use ServesCalendarSetting;

    public function __construct(private readonly CalendarSettingsObjects $settings) {}

    public static function name(): string
    {
        return 'AvailabilitySettings/changes';
    }

    protected static function type(): string
    {
        return CalendarSettingsObjects::AVAILABILITY;
    }

    public function handle(string $username, array $args): array
    {
        return $this->settingChanges($username, $args);
    }
}
