<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Models\DriveShareGrant;

/**
 * A guest whose last grant is gone keeps the account (history and authorship survive), but
 * every session ends (Epic #2840). Called after a grant is removed or a share revoked.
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
