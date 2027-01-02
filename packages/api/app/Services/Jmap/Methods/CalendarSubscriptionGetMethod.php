<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSubscriptionService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSubscription/get (#3228): the user's subscriptions to remote ICS calendars. `calendarId` is the Calendar the events are copied into.
 */
final class CalendarSubscriptionGetMethod implements JmapMethodInterface
{
    use ServesComputedList;

    public function __construct(private readonly CalendarSubscriptionService $subscriptions) {}

    public static function name(): string
    {
        return 'CalendarSubscription/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CALENDAR_SETTINGS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        return $this->computedGet($username, $args, $this->subscriptions->read($username));
    }
}
