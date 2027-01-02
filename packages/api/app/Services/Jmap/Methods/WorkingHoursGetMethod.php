<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\Methods\Concerns\ServesCalendarSetting;

/**
 * WorkingHours/get (#3228): the user's working hours (#2933).
 */
final class WorkingHoursGetMethod implements JmapMethodInterface
{
    use ServesCalendarSetting;

    public function __construct(private readonly CalendarSettingsObjects $settings) {}

    public static function name(): string
    {
        return 'WorkingHours/get';
    }

    protected static function type(): string
    {
        return CalendarSettingsObjects::WORKING_HOURS;
    }

    public function handle(string $username, array $args): array
    {
        return $this->settingGet($username, $args);
    }
}
