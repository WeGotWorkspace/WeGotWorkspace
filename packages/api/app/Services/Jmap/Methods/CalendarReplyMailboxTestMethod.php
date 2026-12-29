<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarSettingsObjects;
use App\Services\Jmap\Methods\Concerns\ServesCalendarSetting;

/**
 * CalendarReplyMailbox/test (#3228): log in to the connected reply mailbox
 * again and refresh its trusted server. Response: `mailbox` (the singleton)
 * and `newState`. No mailbox is `notFound`; a spent login budget is
 * `serverUnavailable` with `retryAfter`; a failed login is `invalidArguments`
 * with the IMAP `code`.
 */
final class CalendarReplyMailboxTestMethod implements JmapMethodInterface
{
    use ServesCalendarSetting;

    public function __construct(private readonly CalendarSettingsObjects $settings) {}

    public static function name(): string
    {
        return 'CalendarReplyMailbox/test';
    }

    protected static function type(): string
    {
        return CalendarSettingsObjects::REPLY_MAILBOX;
    }

    public function handle(string $username, array $args): array
    {
        try {
            $mailbox = $this->settings->testReplyMailbox($username);
        } catch (ApiHttpException $e) {
            throw self::methodError($e);
        }

        return ['accountId' => $username, 'mailbox' => $mailbox, 'newState' => $this->settings->state($username)];
    }
}
