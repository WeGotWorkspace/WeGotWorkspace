<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Models\CollabPeer;
use App\Models\DriveShareGrant;
use App\Services\Rtc\Signaling\HttpSignalingStore;
use App\Services\Rtc\Signaling\RtcSignalingPolicy;

/**
 * A guest whose last grant is gone keeps the account (history and authorship survive), but
 * every session ends (Epic #2840), and they leave every live document room at once. Called
 * after a grant is removed or a share revoked.
 */
final class GuestGrantLoss
{
    public function __construct(private GuestIdentities $guests) {}

    /**
     * Guests that hold an active grant on the share, to check after it changes.
     *
     * @return list<string>
     */
    public function guestsOnShare(string $shareId): array
    {
        $usernames = DriveShareGrant::query()
            ->where('share_id', $shareId)
            ->where('grantee_type', 'user')
            ->where('status', 'active')
            ->where('grantee_user', 'like', GuestUsername::PREFIX.'%')
            ->pluck('grantee_user')
            ->all();

        return array_values(array_map(static fn (mixed $username): string => (string) $username, $usernames));
    }

    /** @param  list<string>  $usernames */
    public function endSessionsWithoutGrants(array $usernames): void
    {
        foreach (array_unique($usernames) as $username) {
            if (! GuestUsername::isGuest($username) || $this->hasLiveGrant($username)) {
                continue;
            }
            $this->guests->revokeSessions($username);
            $this->leaveDocumentRooms($username);
        }
    }

    /**
     * A member who loses access leaves the room on their next poll (403). A guest's next poll
     * gets 401 because the session ended first, so their peers leave here: the roster drops
     * them on everyone's next poll and the other peers close their data channels.
     */
    private function leaveDocumentRooms(string $username): void
    {
        $store = new HttpSignalingStore(RtcSignalingPolicy::collab());
        $peers = CollabPeer::query()->where('owner_user', 'u:'.$username)->get(['room', 'peer_id']);
        foreach ($peers as $peer) {
            $store->leave((string) $peer->room, (string) $peer->peer_id);
        }
    }

    private function hasLiveGrant(string $username): bool
    {
        return DriveShareGrant::query()
            ->where('grantee_type', 'user')
            ->where('grantee_user', $username)
            ->where('status', 'active')
            ->whereHas('share', static fn ($share) => $share->whereNull('revoked_at'))
            ->exists();
    }
}
