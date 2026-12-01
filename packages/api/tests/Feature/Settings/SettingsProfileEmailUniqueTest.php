<?php

declare(strict_types=1);

namespace Tests\Feature\Settings;

use App\Models\Principal;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk A: the self-service profile cannot take an address another account uses. */
final class SettingsProfileEmailUniqueTest extends WgwDatabaseTestCase
{
    use SettingsTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpSettingsFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownSettingsFixtures();
        parent::tearDown();
    }

    public function test_profile_rejects_an_address_in_use(): void
    {
        $this->withBearer($this->userBearerToken())
            ->putJson('/api/v1/settings/profile', ['email' => 'alice@example.test', 'currentPassword' => 'secret'])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request')
            ->assertJsonPath('error', 'That email address is already in use by another account.');

        $this->assertSame('bob@example.test', Principal::forUsername('bob')?->email);
    }

    public function test_profile_rejects_a_case_variant_of_an_address_in_use(): void
    {
        $this->withBearer($this->userBearerToken())
            ->putJson('/api/v1/settings/profile', ['email' => ' ALICE@Example.Test', 'currentPassword' => 'secret'])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request');
    }

    public function test_profile_stores_the_address_normalized(): void
    {
        $this->withBearer($this->userBearerToken())
            ->putJson('/api/v1/settings/profile', ['email' => ' Robert@Example.TEST ', 'currentPassword' => 'secret'])
            ->assertOk()
            ->assertJsonPath('user.email', 'robert@example.test');
    }

    public function test_profile_saving_the_own_address_in_another_case_is_allowed(): void
    {
        $this->withBearer($this->userBearerToken())
            ->putJson('/api/v1/settings/profile', ['displayName' => 'Bobby', 'email' => 'BOB@example.test', 'currentPassword' => 'secret'])
            ->assertOk()
            ->assertJsonPath('user.email', 'bob@example.test');
    }

    public function test_profile_clearing_the_email_stores_null(): void
    {
        $this->withBearer($this->userBearerToken())
            ->putJson('/api/v1/settings/profile', ['email' => '', 'currentPassword' => 'secret'])
            ->assertOk();

        $this->assertNull(Principal::forUsername('bob')?->email);
    }
}
