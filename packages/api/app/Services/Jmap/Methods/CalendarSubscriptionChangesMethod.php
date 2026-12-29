<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSubscriptionService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSubscription/changes (#3228).
 */
final class CalendarSubscriptionChangesMethod implements JmapMethodInterface
{
    use ServesComputedList;

    public function __construct(private readonly CalendarSubscriptionService $subscriptions) {}

    public static function name(): string
    {
        return 'CalendarSubscription/changes';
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
        return $this->computedChanges(CalendarSubscriptionService::TYPE, $username, $args, $this->subscriptions->read($username));
    }
}
