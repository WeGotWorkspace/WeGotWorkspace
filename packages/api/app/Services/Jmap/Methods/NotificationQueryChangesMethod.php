<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;
use App\Services\Jmap\Notifications\NotificationQuery;
use App\Services\Notify\NotificationChangeLog;

/**
 * Notification/queryChanges from the change log (RFC 8620 §5.6): every
 * changed or destroyed id is in `removed` (an id that was not in the old
 * results is allowed there), and every created or changed id that matches
 * now is in `added` with its index. `upToId` is ignored.
 */
final class NotificationQueryChangesMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    public function __construct(
        private readonly NotificationQuery $query,
        private readonly NotificationChangeLog $log,
    ) {}

    public static function name(): string
    {
        return 'Notification/queryChanges';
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
        $since = $args['sinceQueryState'] ?? null;
        if (! is_string($since)) {
            throw new JmapMethodException('invalidArguments', 'sinceQueryState is required.');
        }
        $filter = $this->queryFilter($args, NotificationQuery::FILTERS);
        $this->query->guardSort($args);
        $maxChanges = $args['maxChanges'] ?? null;
        if ($maxChanges !== null && (! is_int($maxChanges) || $maxChanges < 1)) {
            throw new JmapMethodException('invalidArguments', 'maxChanges must be null or a positive integer.');
        }

        $delta = ctype_digit($since) ? $this->log->changes($username, (int) $since, PHP_INT_MAX) : null;
        if ($delta === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Query state is invalid or expired.');
        }
        $changed = [...$delta['created'], ...$delta['updated']];
        $removed = [...$delta['updated'], ...$delta['destroyed']];
        if ($maxChanges !== null && count($changed) + count($removed) > $maxChanges) {
            throw new JmapMethodException('tooManyChanges', 'More changes than maxChanges.');
        }

        $isChanged = array_fill_keys($changed, true);
        $added = [];
        foreach ($this->query->ids($username, $filter) as $index => $id) {
            if (isset($isChanged[$id])) {
                $added[] = ['id' => $id, 'index' => $index];
            }
        }
        $response = [
            'accountId' => $username,
            'oldQueryState' => $since,
            'newQueryState' => (string) $delta['newState'],
            'removed' => $removed,
            'added' => $added,
        ];
        if (($args['calculateTotal'] ?? false) === true) {
            $response['total'] = count($this->query->ids($username, $filter));
        }

        return $response;
    }
}
