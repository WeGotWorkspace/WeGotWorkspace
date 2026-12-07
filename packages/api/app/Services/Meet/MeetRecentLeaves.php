<?php

declare(strict_types=1);

namespace App\Services\Meet;

use Illuminate\Support\Facades\Cache;

/**
 * Who just left a call, so a reload is not mistaken for a newcomer (#2627).
 *
 * A reload sends the leave beacon on `pagehide`, which deletes the peer row,
 * and then joins with a new peer id. When the room cap dropped under a running
 * call (the relay tree switch, a lower admin choice), that rejoin would get
 * `room_full`. A guest's session key lives only in memory, so a reload mints a
 * new one: a guest's record is keyed on the browser alone. A Team member's
 * record also carries the account, so the same account on another device still
 * counts as a newcomer. It lasts as long as a
 * silent peer would have kept its seat (the Meet peer timeout) and is used once.
 */
final class MeetRecentLeaves
{
    public function __construct(private readonly int $ttlSeconds) {}

    public function remember(string $room, string $browserId, string $ownerMarker): void
    {
        if ($browserId === '' || $ownerMarker === '') {
            return;
        }
        Cache::put($this->key($room, $browserId, $ownerMarker), true, $this->ttlSeconds);
    }

    /** True once for a browser and owner that left this room within the timeout. */
    public function takeReturning(string $room, ?string $browserId, string $ownerMarker): bool
    {
        if ($browserId === null || $browserId === '' || $ownerMarker === '') {
            return false;
        }

        return Cache::pull($this->key($room, $browserId, $ownerMarker)) === true;
    }

    private function key(string $room, string $browserId, string $ownerMarker): string
    {
        $owner = str_starts_with($ownerMarker, 'u:') ? $ownerMarker : '';

        return 'meet:recent-leave:'.hash('sha256', $room."\0".$browserId."\0".$owner);
    }
}
