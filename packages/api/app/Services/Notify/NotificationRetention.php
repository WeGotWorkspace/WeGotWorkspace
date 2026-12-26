<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Models\NotificationDelivery;
use Illuminate\Support\Carbon;

/**
 * Notifications leave the bell after 90 days, read or not.
 *
 * A row of a kind without a source (Docs, Sheets, calendar invite and RSVP,
 * the security notice), and every row from before #3034, keeps a copy of what
 * it was about: an event title, a file name, the first 140 characters of a
 * comment. Without an end those copies stayed for as long as the workspace,
 * long after the message or file itself was gone. The bell shows the newest
 * 100 anyway.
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
