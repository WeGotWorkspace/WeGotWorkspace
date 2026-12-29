<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarRepository;
use App\Services\Calendars\CalendarSchedulingInbox;
use App\Services\Calendars\CalendarSchedulingNotificationService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ChargesApiObjects;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * CalendarSchedulingNotification/set (#3228). Only the server creates
 * notifications, and a notification is not edited: a destroy dismisses it
 * (the REST `DELETE`). An answer goes through
 * {@see CalendarSchedulingNotificationRespondMethod}.
 */
final class CalendarSchedulingNotificationSetMethod implements JmapMethodInterface
{
    use ChargesApiObjects;
    use ServesComputedList;
    use ValidatesSetArguments;

    public function __construct(
        private readonly CalendarSchedulingInbox $inbox,
        private readonly CalendarSchedulingNotificationService $notifications,
        private readonly CalendarRepository $calendars,
    ) {}

    public static function name(): string
    {
        return 'CalendarSchedulingNotification/set';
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
        $oldState = $this->state($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $notCreated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = ['type' => 'forbidden', 'description' => 'Scheduling notifications are created by the server only.'];
        }
        $notUpdated = [];
        foreach (array_keys($update) as $id) {
            $notUpdated[(string) $id] = ['type' => 'forbidden', 'description' => 'Answer with CalendarSchedulingNotification/respond.'];
        }
        $destroyed = [];
        $notDestroyed = [];
        foreach ($destroy as $id) {
            if (! is_string($id) || $id === '') {
                continue;
            }
            if (! $this->chargeApiObject($username)) {
                $notDestroyed[$id] = self::budgetSpent();

                continue;
            }
            try {
                $this->notifications->dismiss($username, $id);
                $destroyed[] = $id;
            } catch (ApiHttpException $e) {
                $notDestroyed[$id] = self::setError($e);
            }
        }

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => $destroyed === [] ? $oldState : $this->state($username),
            'created' => [],
            'updated' => [],
            'destroyed' => $destroyed,
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }

    private function state(string $username): string
    {
        return $this->inbox->state($username, $this->calendars->accessibleVeventInstances($username));
    }
}
