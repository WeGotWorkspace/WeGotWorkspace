<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;

/**
 * TaskNotification/get (draft-ietf-jmap-tasks-07 §5): this server keeps no
 * TaskNotification objects (Epic #3170 non-goal; the notification inbox is the
 * user-facing feed), so the list is always empty and every asked id is notFound.
 * The methods exist so the tasks capability is honest.
 */
final class TaskNotificationGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    /** The one state of the always-empty TaskNotification set. */
    public const STATE = '0';

    public static function name(): string
    {
        return 'TaskNotification/get';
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
        $this->getProjection($args);

        return [
            'accountId' => $username,
            'state' => self::STATE,
            'list' => [],
            'notFound' => $this->requestedIds($args) ?? [],
        ];
    }
}
