<?php

declare(strict_types=1);

namespace Tests\Feature\Guest;

use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #2840: the profile says how the account signed up (`origin`), so the client can keep no
 * offline copy for an invited guest (chunk F) and mark their name as external. Access never
 * branches on it on the server; the client reads it from `GET /me` only.
 */
final class ProfileOriginTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->configureWgwJwtKeys();
        $this->seedWgwUser('alice', displayName: 'Alice');
    }

    public function test_me_carries_the_origin_of_the_account(): void
    {
        $this->withBearer($this->issueBearerTokenFor('alice'))->getJson('/api/v1/me')
            ->assertOk()->assertJsonPath('origin', 'local');
        $this->flushHeaders();

        $guest = $this->seedGuest();
        $this->withBearer($this->guestBearerToken($guest))->getJson('/api/v1/me')
            ->assertOk()->assertJsonPath('origin', 'guest')->assertJsonPath('role', 'user');
    }
}
