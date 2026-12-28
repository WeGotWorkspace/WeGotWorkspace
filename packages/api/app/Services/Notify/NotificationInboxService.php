<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Exceptions\ApiHttpException;
use App\Models\Notification;
use App\Models\NotificationDelivery;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;

final class NotificationInboxService
{
    public function __construct(
        private readonly NotificationChangeLog $changeLog,
        private readonly ExternalNotifications $external,
        private readonly NotificationViews $views,
    ) {}

    /**
     * @return array{list: list<array<string, mixed>>, unreadCount: int}
     */
    public function list(string $username, bool $unreadOnly = false): array
    {
        $query = Notification::query()
            ->where('principal', strtolower($username))
            ->orderByDesc('created_at');
        if ($unreadOnly) {
            $query->whereNull('read_at');
        }
        $rows = $query->limit(100)->get();
        $this->views->prime($rows);
        $unreadCount = Notification::query()
            ->where('principal', strtolower($username))
            ->whereNull('read_at')
            ->count();

        return [
            'list' => array_values($rows->map(fn (Notification $row): array => $this->serialize($row))->all()),
            'unreadCount' => $unreadCount,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    public function ack(string $username, string $id): array
    {
        $row = Notification::query()
            ->where('principal', strtolower($username))
            ->where('id', $id)
            ->first();
        if ($row === null) {
            throw new ApiHttpException(404, 'Notification not found.', 'not_found');
        }
        $now = Carbon::now();
        if ($row->read_at === null) {
            $row->read_at = $now;
            $row->save();
        }
        NotificationDelivery::query()
            ->where('notification_id', $row->id)
            ->where('channel', NotificationDelivery::CHANNEL_LOCAL)
            ->whereNull('acked_at')
            ->update(['acked_at' => $now]);

        $row = $row->fresh() ?? $row;
        $this->views->prime([$row]);

        return $this->serialize($row);
    }

    /**
     * {@see ack} for many rows in one request (#2154): marks them read and
     * acks their local delivery. Ids that are not this user's rows, or that
     * do not exist, are skipped, so the reply says nothing about them.
     *
     * One UPDATE for all rows under one inbox sequence ({@see NotificationChangeLog}),
     * instead of one per row.
     *
     * @param  list<string>  $ids
     * @return list<string> the ids that went from unread to read
     */
    public function ackMany(string $username, array $ids): array
    {
        $owned = $this->ownedIds($username, $ids);
        if ($owned === []) {
            return [];
        }
        $read = $this->changeLog->update(
            $username,
            $owned,
            ['read_at' => Carbon::now()],
            static function (Builder $query): void {
                $query->whereNull('read_at');
            },
        );
        $this->markLocalDeliveriesAcked($owned);

        return $read;
    }

    /**
     * Marks this user's rows among $ids unread again. Returns the ids that
     * went from read to unread.
     *
     * @param  list<string>  $ids
     * @return list<string>
     */
    public function markUnread(string $username, array $ids): array
    {
        return $this->changeLog->update(
            $username,
            $ids,
            ['read_at' => null],
            static function (Builder $query): void {
                $query->whereNotNull('read_at');
            },
        );
    }

    /**
     * Record that a visible window, or one in a Meet call, has shown this row,
     * so the VAPID sweep skips push for it on every device.
     */
    public function ackLocalDelivery(string $username, string $id): void
    {
        $row = Notification::query()
            ->where('principal', strtolower($username))
            ->where('id', $id)
            ->first();
        if ($row === null) {
            throw new ApiHttpException(404, 'Notification not found.', 'not_found');
        }
        $this->markLocalDeliveriesAcked([(string) $row->id]);
    }

    /**
     * {@see ackLocalDelivery} for many rows in one request. Ids that are not
     * this user's rows are skipped, so the reply says nothing about them.
     *
     * @param  list<string>  $ids
     */
    public function ackLocalDeliveries(string $username, array $ids): void
    {
        $this->markLocalDeliveriesAcked($this->ownedIds($username, $ids));
    }

    /**
     * The ids among $ids that are this user's rows.
     *
     * @param  list<string>  $ids
     * @return list<string>
     */
    private function ownedIds(string $username, array $ids): array
    {
        return array_values(Notification::query()
            ->where('principal', strtolower($username))
            ->whereIn('id', $ids)
            ->pluck('id')
            ->map(fn (mixed $id): string => (string) $id)
            ->all());
    }

    /**
     * @param  list<string>  $notificationIds
     */
    private function markLocalDeliveriesAcked(array $notificationIds): void
    {
        if ($notificationIds === []) {
            return;
        }
        NotificationDelivery::query()
            ->whereIn('notification_id', $notificationIds)
            ->where('channel', NotificationDelivery::CHANNEL_LOCAL)
            ->whereNull('acked_at')
            ->update(['acked_at' => Carbon::now()]);
    }

    /**
     * @return array<string, mixed>
     */
    public function serialize(Notification $row): array
    {
        $view = $this->views->of($row);

        return [
            'id' => (string) $row->id,
            'eventId' => (string) $row->event_id,
            'domain' => (string) $row->domain,
            'action' => (string) $row->action,
            'data' => $view->data,
            'title' => $view->title,
            'body' => $view->body,
            'navigate' => (string) $row->navigate,
            'tag' => $row->tag !== null ? (string) $row->tag : null,
            'projectId' => $this->external->scope($row, $row->project_id !== null ? (string) $row->project_id : null),
            'groupSlug' => $this->external->scope($row, $row->group_slug !== null ? (string) $row->group_slug : null),
            'readAt' => $row->read_at?->toIso8601String(),
            'createdAt' => $row->created_at->toIso8601String(),
        ];
    }

    public function recordLocalDelivery(
        Notification $row,
        int $delaySeconds = NotificationDelivery::LOCAL_ACK_GRACE_SECONDS,
    ): void {
        $exists = NotificationDelivery::query()
            ->where('notification_id', $row->id)
            ->where('channel', NotificationDelivery::CHANNEL_LOCAL)
            ->exists();
        if ($exists) {
            return;
        }
        $now = Carbon::now();
        NotificationDelivery::query()->create([
            'id' => (string) Str::ulid(),
            'notification_id' => $row->id,
            'principal' => (string) $row->principal,
            'channel' => NotificationDelivery::CHANNEL_LOCAL,
            'due_at' => $now->copy()->addSeconds($delaySeconds),
            'created_at' => $now,
        ]);
    }
}
