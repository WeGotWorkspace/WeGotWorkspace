<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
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
        private readonly NotificationChangeLog $changeLog,
    ) {}

    /**
     * Deletes notifications older than KEEP_DAYS and their deliveries, and
     * the change log's old tombstones. Returns how many notifications went.
     */
    public function prune(): int
    {
        $cutoff = Carbon::now()->subDays(self::KEEP_DAYS);
        $deleted = 0;

        do {
            $rows = Notification::query()
                ->where('created_at', '<', $cutoff)
                ->orderBy('id')
                ->limit(self::BATCH)
                ->get(['id', 'principal']);
            if ($rows->isEmpty()) {
                break;
            }
            $byPrincipal = [];
            foreach ($rows as $row) {
                $byPrincipal[strtolower((string) $row->principal)][] = (string) $row->id;
            }
            $deleted += $this->changeLog->destroyByPrincipal($byPrincipal);
        } while ($rows->count() === self::BATCH);
        $this->changeLog->pruneTombstones();

        return $deleted;
    }
}
