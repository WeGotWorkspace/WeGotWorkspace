<?php

declare(strict_types=1);

namespace Tests\Support;

use App\Models\GuestIdentity;
use App\Services\Guest\GuestIdentities;
use App\Services\Guest\GuestSignInLinks;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * Invited external guests (Epic #2840): a guest identity and a signed-in guest session.
 * Needs JWT keys ({@see TestCase::configureWgwJwtKeys()}).
 */
trait GuestTestFixtures
{
    protected function seedGuest(string $email = 'gina@outside.example', string $displayName = 'Gina Outside', string $invitedBy = 'alice'): GuestIdentity
    {
        return $this->app->make(GuestIdentities::class)->findOrCreateForInvite($email, $displayName, $invitedBy);
    }

    /** Signs the guest in through a sign-in link, as the guest page does. */
    protected function signInGuest(GuestIdentity $guest, string $ip = '198.51.100.7'): TestResponse
    {
        $token = $this->app->make(GuestSignInLinks::class)->issue($guest->username);

        return $this->withServerVariables(['REMOTE_ADDR' => $ip])
            ->postJson('/api/v1/auth/guest-sessions', ['token' => $token]);
    }

    protected function guestBearerToken(GuestIdentity $guest): string
    {
        return (string) $this->signInGuest($guest)->assertOk()->json('access_token');
    }

    /** Redeems an invitation token through the public guest route; the guest `username` is in the response. */
    protected function acceptGuestInvite(string $token, string $displayName = 'Invited Guest'): TestResponse
    {
        return $this->postJson('/api/v1/auth/guest-invitations/accept', ['token' => $token, 'displayName' => $displayName]);
    }
}
