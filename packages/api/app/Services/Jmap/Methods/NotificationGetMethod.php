<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\Notification;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\HandlesGetArguments;
use App\Services\Notify\NotificationInboxMarkers;
use App\Services\Notify\NotificationInboxService;
use App\Services\Notify\NotificationViews;

/**
 * Notification/get: rows of the caller's own inbox, in the shape of the
 * `Notification` schema. Another user's id is notFound.
 */
final class NotificationGetMethod implements JmapMethodInterface
{
    use HandlesGetArguments;

    public function __construct(
        private readonly NotificationInboxMarkers $markers,
        private readonly NotificationInboxService $inbox,
        private readonly NotificationViews $views,
    ) {}

    public static function name(): string
    {
        return 'Notification/get';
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
        $projection = $this->getProjection($args);
        $ids = $this->requestedIds($args);
        // The state before the rows: a write that commits in between shows up again in
        // Notification/changes, never not at all.
        $state = (string) $this->markers->markerFor($username);

        $query = Notification::query()->where('principal', strtolower($username));
        if ($ids !== null) {
            $query->whereIn('id', $ids);
        } else {
            $this->guardGetAllBound(array_fill(0, (clone $query)->count(), true));
        }
        $rows = $query->orderByDesc('created_at')->orderByDesc('id')->get();
        $this->views->prime($rows);

        $list = [];
        $found = [];
        foreach ($rows as $row) {
            $found[(string) $row->id] = true;
            $list[] = $projection->apply($this->inbox->serialize($row));
        }

        return [
            'accountId' => $username,
            'state' => $state,
            'list' => $list,
            'notFound' => $ids === null ? [] : array_values(array_filter($ids, static fn (string $id): bool => ! isset($found[$id]))),
        ];
    }
}
