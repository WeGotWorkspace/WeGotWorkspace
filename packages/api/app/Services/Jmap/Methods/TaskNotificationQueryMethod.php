<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\JmapMethodException;
use App\Services\Jmap\Methods\Concerns\HandlesQueryArguments;

/**
 * TaskNotification/query over the always-empty set ({@see TaskNotificationGetMethod}).
 * The -07 filter conditions and the `created` sort are accepted; the result is empty.
 */
final class TaskNotificationQueryMethod implements JmapMethodInterface
{
    use HandlesQueryArguments;

    private const FILTERS = ['after', 'before', 'type', 'taskIds'];

    public static function name(): string
    {
        return 'TaskNotification/query';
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
        $this->queryFilter($args, self::FILTERS);
        $sort = $args['sort'] ?? [];
        if (! is_array($sort) || ! array_is_list($sort)) {
            throw new JmapMethodException('invalidArguments', 'sort must be null or an array of comparators.');
        }
        foreach ($sort as $comparator) {
            if (! is_array($comparator) || ($comparator['property'] ?? null) !== 'created') {
                throw new JmapMethodException('unsupportedSort', 'TaskNotification sorts only by created.');
            }
        }
        [$position, $limit] = $this->queryWindowArguments($args);

        return [
            ...$this->queryResponse($username, TaskNotificationGetMethod::STATE, [], $position, $limit),
            'canCalculateChanges' => true,
        ];
    }
}
