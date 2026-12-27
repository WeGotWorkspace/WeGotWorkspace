<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;

/**
 * TaskNotification/queryChanges: the always-empty query never changes
 * ({@see TaskNotificationGetMethod}).
 */
final class TaskNotificationQueryChangesMethod implements JmapMethodInterface
{
    public static function name(): string
    {
        return 'TaskNotification/queryChanges';
    }

    public static function capability(): string
    {
        return JmapCapabilities::TASKS;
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
        if ($since !== TaskNotificationGetMethod::STATE) {
            throw new JmapMethodException('cannotCalculateChanges', 'Query state is invalid or expired.');
        }

        return [
            'accountId' => $username,
            'oldQueryState' => $since,
            'newQueryState' => TaskNotificationGetMethod::STATE,
            'removed' => [],
            'added' => [],
        ];
    }
}
