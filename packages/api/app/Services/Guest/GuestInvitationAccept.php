<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Exceptions\ApiHttpException;
use App\Models\DriveShareGrant;
use App\Models\User;
use App\Services\Auth\AuthTokenService;
use App\Services\Drive\DriveShareChangeRecorder;
use App\Services\Drive\DriveShareOwnerReach;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Accepting an invitation to a document (Epic #2840 chunk C). Public: whoever holds the token is
 * the invited address. It finds or creates the guest identity for that address, turns the pending
 * email grant into a user grant to the `gst-` user, and signs the guest in. A member signed in in
 * the same browser does not matter: the grant never goes to the caller's account.
 */
final class GuestInvitationAccept
{
    private const NOT_FOUND = 'Invite not found.';

    public function __construct(
        private GuestIdentities $guests,
        private DriveShareOwnerReach $ownerReach,
        private DriveShareChangeRecorder $shareChanges,
        private AuthTokenService $tokens,
    ) {}

    /**
     * @return array{tokens: array{access_token: string, refresh_token: string, token_type: string, expires_in: int, refresh_expires_in: int, role: 'guest'|'user'|'admin', username: string}, share: array{id: string, path: string}}
     */
    public function accept(string $token, ?string $displayName): array
    {
        $hash = DriveShareGrant::hashInviteToken($token);

        $result = DB::connection('wgw')->transaction(function () use ($hash, $displayName): array {
            /** @var DriveShareGrant|null $grant */
            $grant = DriveShareGrant::query()
                ->with('share')
                ->where('invite_token_hash', $hash)
                ->where('grantee_type', 'email')
                ->where('status', 'pending')
                ->lockForUpdate()
                ->first();
            $share = $grant?->share;
            if ($grant === null || $share === null || $share->revoked_at !== null) {
                throw new ApiHttpException(404, self::NOT_FOUND, 'not_found');
            }
            if ($grant->invite_expires_at !== null && $grant->invite_expires_at->lessThanOrEqualTo(Carbon::now())) {
                throw new ApiHttpException(410, 'This invite has expired.', 'invite_expired');
            }
            // Interim (Epic #2840): while the share is dormant (its owner cannot reach the item,
            // e.g. after leaving the Team) the invitation is kept but cannot be accepted; a grant
            // would open nothing. It works again once the owner can reach the item.
            if (! $this->ownerReach->ownerReachesShare($share)) {
                throw new ApiHttpException(409, 'This invitation cannot be used right now. Ask the person who invited you.', 'invite_dormant');
            }

            $email = (string) $grant->grantee_email;
            $identity = $this->guests->findByEmail($email);
            if ($identity !== null && $grant->invite_link_handed) {
                // The link went to the inviter, who is not the invited person. The guest already
                // exists, so the share is theirs after they sign in the way they always do.
                throw new ApiHttpException(409, 'This address already has an account here. Sign in to open the item.', 'existing_account');
            }
            if ($identity === null) {
                $name = trim((string) $displayName);
                if ($name === '') {
                    throw new ApiHttpException(400, 'Choose the name others will see.', 'display_name_required');
                }
                $identity = $this->guests->findOrCreateForInvite($email, $name, (string) $share->owner_username);
            }
            $user = User::query()->where('username', $identity->username)->first();
            if (! $identity->isActive() || $user === null || ! $user->isGuest() || ! $user->isEnabled()) {
                throw new ApiHttpException(404, self::NOT_FOUND, 'not_found');
            }

            $grant->grantee_type = 'user';
            $grant->grantee_user = $identity->username;
            $grant->status = 'active';
            $grant->invite_token = null;
            $grant->invite_token_hash = null;
            $grant->invite_token_cipher = null;
            $grant->invite_expires_at = null;
            $grant->invite_link_handed = false;
            $grant->save();
            $this->shareChanges->record((string) $share->path);

            return ['username' => $identity->username, 'share' => ['id' => (string) $share->id, 'path' => (string) $share->path]];
        });

        return [
            'tokens' => $this->tokens->issueForUsername($result['username']),
            'share' => $result['share'],
        ];
    }
}
