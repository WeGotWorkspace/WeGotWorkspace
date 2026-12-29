<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods;

use App\Models\Notification;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Methods\Concerns\ValidatesSetArguments;
use App\Services\Notify\NotificationChangeLog;
use App\Services\Notify\NotificationInboxMarkers;
use App\Services\Notify\NotificationInboxService;

/**
 * Notification/set over the caller's own inbox:
 *
 * - update: `readAt` only. Any date-time marks the row read; the server keeps
 *   its own time and returns it. null marks it unread again. Reading a row
 *   also acks its local delivery, so the push sweep skips it.
 * - destroy: dismisses the row (gone from the bell, and from every device).
 * - create: `forbidden`; only the server creates notifications.
 *
 * All reads of one call share one inbox sequence, and so do all unreads and
 * all dismissals: "mark all read" is one state change, not a hundred.
 */
final class NotificationSetMethod implements JmapMethodInterface
{
    use ValidatesSetArguments;

    public function __construct(
        private readonly NotificationInboxMarkers $markers,
        private readonly NotificationInboxService $inbox,
        private readonly NotificationChangeLog $log,
    ) {}

    public static function name(): string
    {
        return 'Notification/set';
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
        $oldState = (string) $this->markers->markerFor($username);
        $this->guardIfInState($args, $oldState);
        [$create, $update, $destroy] = $this->setOperations($args);

        $notCreated = [];
        foreach (array_keys($create) as $creationId) {
            $notCreated[(string) $creationId] = ['type' => 'forbidden', 'description' => 'Notifications are created by the server only.'];
        }

        $owned = $this->ownedIds($username, [...array_map(strval(...), array_keys($update)), ...array_filter($destroy, is_string(...))]);
        $notUpdated = [];
        $read = [];
        $unread = [];
        foreach ($update as $id => $patch) {
            $id = (string) $id;
            $error = $this->patchError($patch);
            if (! isset($owned[$id])) {
                $notUpdated[$id] = ['type' => 'notFound', 'description' => 'Notification not found.'];
            } elseif ($error !== null) {
                $notUpdated[$id] = $error;
            } elseif ($patch['readAt'] === null) {
                $unread[] = $id;
            } else {
                $read[] = $id;
            }
        }
        $notDestroyed = [];
        $dismiss = [];
        foreach ($destroy as $id) {
            if (! is_string($id) || ! isset($owned[$id])) {
                $notDestroyed[is_string($id) ? $id : ''] = ['type' => 'notFound', 'description' => 'Notification not found.'];
            } elseif (isset($update[$id])) {
                $notDestroyed[$id] = ['type' => 'willDestroy', 'description' => 'The same call updates this notification.'];
            } else {
                $dismiss[] = $id;
            }
        }
        unset($notDestroyed['']);

        $this->inbox->ackMany($username, $read);
        $this->inbox->markUnread($username, $unread);
        $destroyed = $this->log->destroy($username, $dismiss);

        return [
            'accountId' => $username,
            'oldState' => $oldState,
            'newState' => (string) $this->markers->markerFor($username),
            'created' => (object) [],
            'updated' => $this->readAtOf($username, [...$read, ...$unread]),
            'destroyed' => $destroyed,
            'notCreated' => (object) $notCreated,
            'notUpdated' => (object) $notUpdated,
            'notDestroyed' => (object) $notDestroyed,
        ];
    }

    /** @return array{type: string, description: string, properties?: list<string>}|null */
    private function patchError(mixed $patch): ?array
    {
        if (! is_array($patch) || $patch === [] || array_is_list($patch)) {
            return ['type' => 'invalidPatch', 'description' => 'The patch must be an object.'];
        }
        $other = array_values(array_diff(array_keys($patch), ['readAt']));
        if ($other !== []) {
            return ['type' => 'invalidProperties', 'description' => 'Only readAt can be changed.', 'properties' => array_map(strval(...), $other)];
        }
        $readAt = $patch['readAt'];
        if ($readAt !== null && (! is_string($readAt) || strtotime($readAt) === false)) {
            return ['type' => 'invalidProperties', 'description' => 'readAt must be null or a date-time.', 'properties' => ['readAt']];
        }

        return null;
    }

    /**
     * @param  list<string>  $ids
     * @return array<string, true>
     */
    private function ownedIds(string $username, array $ids): array
    {
        if ($ids === []) {
            return [];
        }
        $owned = Notification::query()->where('principal', strtolower($username))->whereIn('id', $ids)->pluck('id');

        return array_fill_keys(array_map(strval(...), $owned->all()), true);
    }

    /**
     * The server's `readAt` of each updated row: it keeps its own time.
     *
     * @param  list<string>  $ids
     * @return array<string, array{readAt: string|null}>|object
     */
    private function readAtOf(string $username, array $ids): array|object
    {
        if ($ids === []) {
            return (object) [];
        }
        $out = [];
        foreach (Notification::query()->where('principal', strtolower($username))->whereIn('id', $ids)->get(['id', 'read_at']) as $row) {
            $out[(string) $row->id] = ['readAt' => $row->read_at?->toIso8601String()];
        }

        return $out;
    }
}
