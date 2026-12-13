<?php

declare(strict_types=1);

namespace App\Services\Principal;

use App\Exceptions\RealtimeApiException;
use App\Services\Teams\TeamColleagues;

/**
 * Room validation + access check for principal presence rooms.
 *
 * Decoded principal rooms (the part after the `p_` prefix) have two forms:
 * `groups.{slug}`, the Team `principals/groups/{slug}`; only its members may join.
 * `projects.{id}`, a live Project with at least one collaborator (#2841); its Team's
 * members and its collaborators may join. Without a collaborator the Project has no
 * room of its own (members meet in the Team room), so it answers like any unknown room.
 * Presence follows Teams (#1921), so a user sees only colleagues from their own
 * Teams online. The old instance-wide `workspace` room is refused for everyone,
 * admins included, like any other room name.
 */
final class PrincipalRoomAuthorizer
{
    private const GROUP_ROOM_PREFIX = 'groups.';

    public const PROJECT_ROOM_PREFIX = 'projects.';

    public function __construct(private TeamColleagues $teams) {}

    public function cleanRoom(mixed $room): string
    {
        if (! is_string($room) || preg_match('/^[A-Za-z0-9._-]{1,150}$/', $room) !== 1) {
            throw new RealtimeApiException(400, 'invalid_room');
        }

        return $room;
    }

    public function assertMayJoin(string $room, string $username): void
    {
        if (str_starts_with($room, self::GROUP_ROOM_PREFIX)) {
            $slug = substr($room, strlen(self::GROUP_ROOM_PREFIX));
            if ($slug !== '' && $this->teams->isOwnTeam($username, $slug)) {
                return;
            }
        }

        if (str_starts_with($room, self::PROJECT_ROOM_PREFIX)) {
            $projectId = substr($room, strlen(self::PROJECT_ROOM_PREFIX));
            $audience = $projectId === '' ? null : $this->teams->projectAudience($projectId);
            if ($audience !== null && $audience->hasCollaborators() && $audience->contains($username)) {
                return;
            }
        }

        throw new RealtimeApiException(403, 'forbidden', 'You do not have access to this presence room.');
    }
}
