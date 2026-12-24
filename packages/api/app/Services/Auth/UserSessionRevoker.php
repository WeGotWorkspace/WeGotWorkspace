<?php

declare(strict_types=1);

namespace App\Services\Auth;

use App\Models\AuthChallenge;
use App\Models\PushSubscription;
use App\Models\User;
use App\Services\Native\NativeDeviceSessions;
use Laravel\Passport\Passport;

/**
 * Drops bearer refresh tokens (those of native devices too), Passport grants, and push subscriptions for one user.
 *
 * revokeAll() bumps ui_session_epoch and access_token_epoch; bumpEpoch() bumps only ui_session_epoch.
 */
final class UserSessionRevoker
{
    public function __construct(
        private RefreshTokenRepository $refreshTokens,
        private NativeDeviceSessions $devices,
    ) {}

    public function revokeAll(string $username): void
    {
        $username = strtolower(trim($username));
        if ($username === '') {
            return;
        }

        // One transaction, so a crash cannot commit the bump alone. A refresh token minted
        // under the old epoch is refused by AuthTokenService::tokenResponse either way.
        // Open two-factor challenges go too: a password step taken before this must not
        // finish into a session after it.
        User::query()->getConnection()->transaction(function () use ($username): void {
            User::query()->where('username', $username)->increment('access_token_epoch');
            $this->refreshTokens->revokeAllForUsername($username);
            $this->devices->forgetUser($username);
            AuthChallenge::query()->where('username', $username)->delete();
        });

        $user = User::query()->where('username', $username)->first();
        if ($user !== null) {
            $tokens = Passport::token()->newQuery()
                ->where('user_id', $user->getAuthIdentifier())
                ->where('revoked', false)
                ->get();
            if ($tokens->isNotEmpty()) {
                $ids = $tokens->modelKeys();
                Passport::token()->newQuery()->whereIn('id', $ids)->update(['revoked' => true]);
                Passport::refreshToken()->newQuery()->whereIn('access_token_id', $ids)->update(['revoked' => true]);
            }
        }

        PushSubscription::query()->where('principal', $username)->delete();
        $this->bumpEpoch($username);
    }

    public function bumpEpoch(string $username): void
    {
        $username = strtolower(trim($username));
        if ($username === '') {
            return;
        }

        User::query()->where('username', $username)->increment('ui_session_epoch');
    }
}
