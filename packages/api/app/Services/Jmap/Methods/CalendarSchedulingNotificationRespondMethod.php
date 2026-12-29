<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Calendars\CalendarSchedulingNotificationService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ChargesApiObjects;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSchedulingNotification/respond (#3228): answer one invitation, as the
 * REST `POST .../respond` did. Arguments: `id`, `participationStatus`
 * (accepted, tentative or declined), and optionally `calendarId`,
 * `recurrenceId` and `scope` (this or future). The answer lands in the user's
 * copy of the event and goes to the organizer by iTIP, unchanged.
 * Response: `notification` (the answered notification) and `newState`.
 */
final class CalendarSchedulingNotificationRespondMethod implements JmapMethodInterface
{
    use ChargesApiObjects;
    use ServesComputedList;

    private const STATUSES = ['accepted', 'tentative', 'declined'];

    private const SCOPES = ['this', 'future'];

    public function __construct(
        private readonly CalendarSchedulingInbox $inbox,
        private readonly CalendarSchedulingNotificationService $notifications,
        private readonly CalendarRepository $calendars,
    ) {}

    public static function name(): string
    {
        return 'CalendarSchedulingNotification/respond';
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
        $id = $args['id'] ?? null;
        if (! is_string($id) || $id === '' || strlen($id) > 255) {
            throw new JmapMethodException('invalidArguments', 'id must be a notification id.');
        }
        $status = $args['participationStatus'] ?? null;
        if (! in_array($status, self::STATUSES, true)) {
            throw new JmapMethodException('invalidArguments', 'participationStatus must be accepted, tentative or declined.');
        }
        $payload = ['participationStatus' => $status];
        foreach (['calendarId' => 255, 'recurrenceId' => 64, 'scope' => 16] as $field => $max) {
            if (! array_key_exists($field, $args)) {
                continue;
            }
            $value = $args[$field];
            if ($value !== null && (! is_string($value) || strlen($value) > $max)) {
                throw new JmapMethodException('invalidArguments', $field.' must be null or a string of at most '.$max.' characters.');
            }
            $payload[$field] = $value;
        }
        if (isset($payload['scope']) && ! in_array($payload['scope'], self::SCOPES, true)) {
            throw new JmapMethodException('invalidArguments', 'scope must be this or future.');
        }

        if (! $this->chargeApiObject($username)) {
            throw new JmapMethodException('serverUnavailable', 'Too many requests.', ['retryAfter' => 60]);
        }
        try {
            $notification = $this->notifications->respond($username, $id, $payload);
        } catch (ApiHttpException $e) {
            throw self::methodError($e);
        }

        return [
            'accountId' => $username,
            'notification' => CalendarSchedulingInbox::present($notification),
            'newState' => $this->inbox->state($username, $this->calendars->accessibleVeventInstances($username)),
        ];
    }
}
