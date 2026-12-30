<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;
use App\Services\Notify\NotificationChangeLog;

/**
 * Notification/changes from the inbox change log ({@see NotificationChangeLog}).
 * `maxChanges` is honoured, except that one write of many rows (a "mark all
 * read") is never split over two pages.
 */
final class NotificationChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public function __construct(private readonly NotificationChangeLog $log) {}

    public static function name(): string
    {
        return 'Notification/changes';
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
        $sinceState = $this->sinceState($args);
        $max = is_int($args['maxChanges'] ?? null)
            ? min($args['maxChanges'], NotificationChangeLog::DEFAULT_MAX_CHANGES)
            : NotificationChangeLog::DEFAULT_MAX_CHANGES;
        $delta = ctype_digit($sinceState) ? $this->log->changes($username, (int) $sinceState, $max) : null;
        if ($delta === null) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => (string) $delta['newState'],
            'hasMoreChanges' => $delta['hasMoreChanges'],
            'created' => $delta['created'],
            'updated' => $delta['updated'],
            'destroyed' => $delta['destroyed'],
        ];
    }
}
