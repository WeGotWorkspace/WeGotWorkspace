<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;
use App\Models\NotificationMarker;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Per-principal change marker for the inbox: the `Notification` push state
 * (#1660, docs/architecture/notifications.md "JMAP") and the JMAP
 * `Notification` state.
 *
 * Every write takes the next marker value as its sequence ({@see next()}):
 * {@see Notification} does it in its model events, and
 * {@see NotificationChangeLog} for the writes that touch many rows at once.
 * A missing row reads as 0.
 */
final class NotificationInboxMarkers
{
    /**
     * Moves the marker without a sequence on any row, so Notification/changes
     * cannot report the write. Only for the #3034 references migration, which
     * runs before the change log exists; the change-log migration then moves
     * the horizon to the marker, so no state from before it is answered.
     * Everything else writes through {@see next()}. A failed bump is logged,
     * never thrown: it must not undo the inbox write.
     */
    public function bump(string $principal): void
    {
        $principal = $this->key($principal);
        if ($principal === '') {
            return;
        }
        try {
            NotificationMarker::query()->upsert(
                [['principal' => $principal, 'marker' => 1]],
                ['principal'],
                ['marker' => DB::raw('marker + 1')],
            );
        } catch (\Throwable $e) {
            Log::error('notification_marker_bump_failed', ['error' => $e->getMessage()]);
        }
    }

    /**
     * The next sequence for a write of $principal's inbox. Call it inside the
     * transaction that writes the rows: the marker row stays locked until it
     * commits, so a reader never sees the new state before the rows that
     * carry it.
     */
    public function next(string $principal): int
    {
        $principal = $this->key($principal);
        NotificationMarker::query()->upsert(
            [['principal' => $principal, 'marker' => 1]],
            ['principal'],
            ['marker' => DB::raw('marker + 1')],
        );

        return $this->markerFor($principal);
    }

    public function markerFor(string $principal): int
    {
        $marker = NotificationMarker::query()
            ->where('principal', $this->key($principal))
            ->value('marker');

        return $marker === null ? 0 : (int) $marker;
    }

    /** Tombstones up to this sequence are gone: an older state cannot be answered. */
    public function prunedFor(string $principal): int
    {
        $pruned = NotificationMarker::query()
            ->where('principal', $this->key($principal))
            ->value('pruned_marker');

        return $pruned === null ? 0 : (int) $pruned;
    }

    /** Raises the horizon to $seq; it never moves down. */
    public function raisePruned(string $principal, int $seq): void
    {
        NotificationMarker::query()
            ->where('principal', $this->key($principal))
            ->where('pruned_marker', '<', $seq)
            ->update(['pruned_marker' => $seq]);
    }

    private function key(string $principal): string
    {
        return strtolower(trim($principal));
    }
}
