<?php

declare(strict_types=1);

namespace App\Services\Jmap\Capabilities;

use App\Services\Jmap\JmapCapabilities;

/**
 * Vendor {@see JmapCapabilities::CALENDAR_SETTINGS} (#3228), behind the same
 * calendar_enabled gate as urn:ietf:params:jmap:calendars.
 */
final class CalendarSettingsCapabilityProvider implements JmapCapabilityProviderInterface
{
    public function __construct(private readonly CalendarsCapabilityProvider $calendars) {}

    public function urn(): string
    {
        return JmapCapabilities::CALENDAR_SETTINGS;
    }

    public function isEnabled(): bool
    {
        return $this->calendars->isEnabled();
    }

    public function sessionCapability(): object
    {
        return (object) [];
    }

    public function accountCapability(): array
    {
        return JmapCapabilities::calendarSettingsAccountCapability();
    }
}
