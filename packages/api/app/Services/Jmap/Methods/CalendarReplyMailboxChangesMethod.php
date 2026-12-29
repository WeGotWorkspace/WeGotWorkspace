<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\Methods\Concerns\ServesCalendarSetting;

/**
 * CalendarReplyMailbox/changes (#3228): the IMAP mailbox the user's invitation replies are read from (#1589); the password is write-only.
 */
final class CalendarReplyMailboxChangesMethod implements JmapMethodInterface
{
    use ServesCalendarSetting;

    public function __construct(private readonly CalendarSettingsObjects $settings) {}

    public static function name(): string
    {
        return 'CalendarReplyMailbox/changes';
    }

    protected static function type(): string
    {
        return CalendarSettingsObjects::REPLY_MAILBOX;
    }

    public function handle(string $username, array $args): array
    {
        return $this->settingChanges($username, $args);
    }
}
