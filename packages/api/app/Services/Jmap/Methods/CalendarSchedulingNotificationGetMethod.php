<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSchedulingNotification/get (#3228): the invitations in the user's
 * scheduling inbox, as the REST inbox listed them. Ids are the inbox row uris.
 */
final class CalendarSchedulingNotificationGetMethod implements JmapMethodInterface
{
    use ServesComputedList;

    public function __construct(private readonly CalendarSchedulingInbox $inbox) {}

    public static function name(): string
    {
        return 'CalendarSchedulingNotification/get';
    }

    public static function capability(): string
    {
        return JmapCapabilities::CALENDAR_INBOX;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        return $this->computedGet($username, $args, $this->inbox->read($username));
    }
}
