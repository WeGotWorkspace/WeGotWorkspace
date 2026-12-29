<?php

declare(strict_types=1);

namespace App\Services\Jmap\Notifications;

use App\Models\Notification;
use App\Services\Jmap\JmapMethodException;

/**
 * The Notification/query result list, shared by query and queryChanges:
 * the filter (`isUnread`) and the one order, newest first.
 */
final class NotificationQuery
{
    public const FILTERS = ['isUnread'];

    /**
     * Every matching id of $username's inbox, newest first.
     *
     * @param  array<string, mixed>  $filter  validated against {@see FILTERS}
     * @return list<string>
     */
    public function ids(string $username, array $filter): array
    {
        $query = Notification::query()->where('principal', strtolower($username));
        if (array_key_exists('isUnread', $filter)) {
            if (! is_bool($filter['isUnread'])) {
                throw new JmapMethodException('invalidArguments', 'filter.isUnread must be a boolean.');
            }
            $filter['isUnread'] ? $query->whereNull('read_at') : $query->whereNotNull('read_at');
        }

        return array_values($query->orderByDesc('created_at')->orderByDesc('id')
            ->pluck('id')
            ->map(static fn (mixed $id): string => (string) $id)
            ->all());
    }

    /**
     * Accepts no sort, or `createdAt` descending: the one order there is.
     *
     * @param  array<string, mixed>  $args
     */
    public function guardSort(array $args): void
    {
        $sort = $args['sort'] ?? [];
        if (! is_array($sort) || ! array_is_list($sort)) {
            throw new JmapMethodException('invalidArguments', 'sort must be null or an array of comparators.');
        }
        foreach ($sort as $comparator) {
            if (! is_array($comparator) || ($comparator['property'] ?? null) !== 'createdAt' || ($comparator['isAscending'] ?? true) !== false) {
                throw new JmapMethodException('unsupportedSort', 'Notifications sort only by createdAt, newest first ({"property": "createdAt", "isAscending": false}).');
            }
        }
    }
}
