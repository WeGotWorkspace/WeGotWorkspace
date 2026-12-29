<?php

declare(strict_types=1);

namespace App\Services\Jmap\Push\Sources;

use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Calendars\CollectionKind;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\PushState;
use App\Services\Jmap\Push\PushStateContext;

/**
 * The scheduling inbox (#3228): an invitation arriving, cancelled or dismissed
 * moves the inbox rows, an answer moves the user's copy of the event. The state
 * is the one `CalendarSchedulingNotification/get` returns.
 */
final class CalendarInboxPushSource extends AbstractPushSource
{
    public function __construct(private readonly CalendarSchedulingInbox $inbox) {}

    public function name(): string
    {
        return 'calendarinbox';
    }

    public function types(): array
    {
        return ['CalendarSchedulingNotification'];
    }

    public function capability(): string
    {
        return JmapCapabilities::CALENDAR_INBOX;
    }

    public function calDavKind(): CollectionKind
    {
        return CollectionKind::EventCalendar;
    }

    public function state(PushStateContext $context): PushState
    {
        return PushState::same($this->inbox->state($context->username, $context->instances(CollectionKind::EventCalendar)));
    }

    public function stateSource(): string
    {
        return 'a hash over the user\'s scheduling inbox rows (uri, etag) and the sync tokens of the event calendars they can see';
    }

    public function note(): string
    {
        return 'WGW type for the invitations inbox (#3228); Calendar and Overview pull `CalendarSchedulingNotification/changes` once per ring.';
    }
}
