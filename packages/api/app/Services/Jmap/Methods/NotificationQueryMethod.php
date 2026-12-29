<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Jmap\Notifications\NotificationQuery;
use App\Services\Notify\NotificationInboxMarkers;

/**
 * Notification/query: the caller's inbox, newest first. Filter `isUnread`
 * (the bell shows the unread rows); `total` is the count of all matches, so
 * the bell's badge comes from the same answer.
 */
final class NotificationQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly NotificationQuery $query,
        private readonly NotificationInboxMarkers $markers,
    ) {}

    public static function name(): string
    {
        return 'Notification/query';
    }

    public static function capability(): string
    {
        return JmapCapabilities::NOTIFICATIONS;
    }

    public function requiresAccountId(): bool
    {
        return true;
    }

    public function handle(string $username, array $args): array
    {
        $filter = $this->queryFilter($args, NotificationQuery::FILTERS);
        $this->query->guardSort($args);
        [$position, $limit] = $this->queryWindowArguments($args);
        $state = (string) $this->markers->markerFor($username);

        return [
            ...$this->queryResponse($username, $state, $this->query->ids($username, $filter), $position, $limit),
            'canCalculateChanges' => true,
        ];
    }
}
