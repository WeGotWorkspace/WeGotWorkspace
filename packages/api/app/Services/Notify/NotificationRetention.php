<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Models\NotificationDelivery;
use Illuminate\Support\Carbon;

/**
 * Notifications leave the bell after 90 days, read or not.
 *
 * A row keeps references to what it was about, not its words (#3034): its
 * text is built from the source when the row is read. Old rows still say
 * who did what and when, long after the message or file itself was gone,
 * and the bell shows the newest 100 anyway.
 */
final class NotificationRetention
{
    public const int KEEP_DAYS = 90;

    private const int BATCH = 500;

    public function __construct(
        private readonly NotificationInboxMarkers $markers,
    ) {}

    /** Deletes notifications older than KEEP_DAYS and their deliveries. Returns how many went. */
    public function prune(): int
    {
        $cutoff = Carbon::now()->subDays(self::KEEP_DAYS);
        $deleted = 0;
        $principals = [];

        do {
            $rows = Notification::query()
                ->where('created_at', '<', $cutoff)
                ->orderBy('id')
                ->limit(self::BATCH)
                ->get(['id', 'principal']);
            if ($rows->isEmpty()) {
                break;
            }
            $ids = $rows->pluck('id')->all();
            foreach ($rows as $row) {
                $principals[strtolower((string) $row->principal)] = true;
            }
            NotificationDelivery::query()->whereIn('notification_id', $ids)->delete();
            $deleted += Notification::query()->whereIn('id', $ids)->delete();
        } while ($rows->count() === self::BATCH);

        // A mass delete skips the model event that moves the marker; an open bell refetches on it.
        foreach (array_keys($principals) as $principal) {
            $this->markers->bump((string) $principal);
        }

        return $deleted;
    }
}
