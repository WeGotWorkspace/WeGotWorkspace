<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;

/**
 * TaskNotification/set: only the server creates notifications (-07 §5), and this
 * one keeps none ({@see TaskNotificationGetMethod}). A create is `forbidden`; an
 * update or destroy names an id that does not exist, so it is `notFound`.
 */
final class TaskNotificationSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public static function name(): string
    {
        return 'TaskNotification/set';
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
        $this->guardIfInState($args, TaskNotificationGetMethod::STATE);
        [$create, $update, $destroy] = $this->setOperations($args);

        $notCreated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = ['type' => 'forbidden', 'description' => 'Task notifications are created by the server only.'];
        }
        $notUpdated = [];
        foreach (array_keys($update) as $id) {
            $notUpdated[(string) $id] = ['type' => 'notFound', 'description' => 'Task notification not found.'];
        }
        $notDestroyed = [];
        foreach ($destroy as $id) {
            if (is_string($id) && $id !== '') {
                $notDestroyed[$id] = ['type' => 'notFound', 'description' => 'Task notification not found.'];
            }
        }

        return [
            'accountId' => $username,
            'oldState' => TaskNotificationGetMethod::STATE,
            'newState' => TaskNotificationGetMethod::STATE,
            'created' => [],
            'updated' => [],
            'destroyed' => [],
            'notCreated' => $notCreated,
            'notUpdated' => $notUpdated,
            'notDestroyed' => $notDestroyed,
        ];
    }
}
