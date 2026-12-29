<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Exceptions\ApiHttpException;
use App\Services\Calendars\CalendarSubscriptionService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\JmapWriteCharge;
use App\Services\Jmap\Methods\Concerns\ServesComputedList;

/**
 * CalendarSubscription/refresh (#3228): fetch the feeds of `ids` again now, as
 * the REST `POST .../refresh` did for one. Response: `refreshed` (id →
 * subscription), `notRefreshed` (id → SetError) and `newState`.
 */
final class CalendarSubscriptionRefreshMethod implements JmapMethodInterface
{
    use ServesComputedList;

    /** Each refresh fetches a remote feed: keep one call short. */
    private const MAX_IDS = 20;

    public function __construct(private readonly CalendarSubscriptionService $subscriptions) {}

    public static function name(): string
    {
        return 'CalendarSubscription/refresh';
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
        $ids = $this->requestedIds($args);
        if ($ids === null || count($ids) > self::MAX_IDS) {
            throw new JmapMethodException('invalidArguments', 'ids must list 1 to '.self::MAX_IDS.' subscription ids.');
        }
        $refreshed = $notRefreshed = [];
        foreach ($ids as $id) {
            try {
                // Each id fetches its feed again: it costs a REST write.
                JmapWriteCharge::charge($username);
                $refreshed[$id] = $this->subscriptions->refresh($username, $id);
            } catch (ApiHttpException $e) {
                $notRefreshed[$id] = self::setError($e);
            }
        }

        return [
            'accountId' => $username,
            'refreshed' => $refreshed === [] ? (object) [] : $refreshed,
            'notRefreshed' => $notRefreshed === [] ? (object) [] : $notRefreshed,
            'newState' => $this->subscriptions->read($username)['state'],
        ];
    }
}
