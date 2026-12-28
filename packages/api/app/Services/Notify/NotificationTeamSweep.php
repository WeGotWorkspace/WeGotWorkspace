<?php

declare(strict_types=1);

namespace App\Services\Notify;

use App\Models\Notification;

/**
 * When someone leaves a Team, what the bell kept about that Team's content leaves with them: a
 * chat snippet, a task title or an event name from a Team they can no longer open is not theirs
 * to keep. Rows about their own things and other Teams stay (#2887).
 */
final class NotificationTeamSweep
{
    public function __construct(private readonly NotificationChangeLog $changeLog) {}

    /** Deletes the rows of $username that carry the Team's slug. Returns how many went. */
    public function afterLeavingTeam(string $username, string $groupSlug): int
    {
        $username = strtolower(trim($username));
        if ($username === '' || $groupSlug === '') {
            return 0;
        }
        $ids = Notification::query()
            ->where('principal', $username)
            ->where('group_slug', $groupSlug)
            ->pluck('id')
            ->all();

        return count($this->changeLog->destroy($username, array_values(array_map(strval(...), $ids))));
    }
}
