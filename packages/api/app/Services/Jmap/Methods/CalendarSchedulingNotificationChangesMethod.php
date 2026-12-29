<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSchedulingNotification/changes (#3228): what changed in the inbox since a state this server gave out.
 */
final class CalendarSchedulingNotificationChangesMethod implements JmapMethodInterface
{
    use ServesComputedList;

    public function __construct(private readonly CalendarSchedulingInbox $inbox) {}

    public static function name(): string
    {
        return 'CalendarSchedulingNotification/changes';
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
        return $this->computedChanges(CalendarSchedulingInbox::TYPE, $username, $args, $this->inbox->read($username));
    }
}
