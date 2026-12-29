<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CalendarSubscriptionService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * The user's ICS subscriptions (#3228): a create, refresh or destroy moves the
 * hash of the list `CalendarSubscription/get` returns. One indexed read.
 */
final class CalendarSubscriptionsPushSource extends AbstractPushSource
{
    public function __construct(private readonly CalendarSubscriptionService $subscriptions) {}

    public function name(): string
    {
        return 'calendarsubscriptions';
    }

    public function types(): array
    {
        return ['CalendarSubscription'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CALENDAR_SETTINGS;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same(CalendarSubscriptionService::stateOf($this->subscriptions->list($context->username)));
    }

    public function stateSource(): string
    {
        return 'a hash over the user\'s subscription rows';
    }

    public function note(): string
    {
        return 'WGW type for ICS subscriptions (#3228); for other JMAP clients; the web app reads subscriptions with the calendar bootstrap.';
    }
}
