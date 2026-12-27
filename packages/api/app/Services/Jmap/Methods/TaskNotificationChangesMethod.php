<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\ValidatesChangesArguments;

/**
 * TaskNotification/changes: nothing ever changes in the always-empty set
 * ({@see TaskNotificationGetMethod}). A state this server never gave out is
 * cannotCalculateChanges.
 */
final class TaskNotificationChangesMethod implements JmapMethodInterface
{
    use ValidatesChangesArguments;

    public static function name(): string
    {
        return 'TaskNotification/changes';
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
        $sinceState = $this->sinceState($args);
        if ($sinceState !== TaskNotificationGetMethod::STATE) {
            throw new JmapMethodException('cannotCalculateChanges', 'Sync state is invalid or expired.');
        }

        return [
            'accountId' => $username,
            'oldState' => $sinceState,
            'newState' => TaskNotificationGetMethod::STATE,
            'hasMoreChanges' => false,
            'created' => [],
            'updated' => [],
            'destroyed' => [],
        ];
    }
}
