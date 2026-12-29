<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSchedulingNotification/query (#3228): the inbox in server order, one page at a time.
 */
final class CalendarSchedulingNotificationQueryMethod implements JmapMethodInterface
{
    use ServesComputedList;

    public function __construct(private readonly CalendarSchedulingInbox $inbox) {}

    public static function name(): string
    {
        return 'CalendarSchedulingNotification/query';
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
        return $this->computedQuery($username, $args, $this->inbox->read($username));
    }
}
