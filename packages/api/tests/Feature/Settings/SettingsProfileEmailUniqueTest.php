<?php

declare(strict_types=1);

namespace Tests\Feature\Settings;

use App\Models\Principal;
use Tests\Support\SettingsOverJmap;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/** #2508 chunk A: the self-service profile cannot take an address another account uses. */
final class SettingsProfileEmailUniqueTest extends WgwDatabaseTestCase
{
    use SettingsOverJmap;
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
        $error = $this->settingsSetError($this->updateUserSettings($this->userBearerToken(), 'bob', ['email' => 'alice@example.test', 'currentPassword' => 'secret']));

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['email'], $error['properties']);
        $this->assertSame('bad_request', $error['code']);
        $this->assertSame('That email address is already in use by another account.', $error['description']);

        $this->assertSame('bob@example.test', Principal::forUsername('bob')?->email);
    }

    public function test_profile_rejects_a_case_variant_of_an_address_in_use(): void
    {
        $error = $this->settingsSetError($this->updateUserSettings($this->userBearerToken(), 'bob', ['email' => ' ALICE@Example.Test', 'currentPassword' => 'secret']));

        $this->assertSame(['email'], $error['properties']);
    }

    public function test_profile_stores_the_address_normalized(): void
    {
        $token = $this->userBearerToken();
        $this->assertSettingsUpdated($this->updateUserSettings($token, 'bob', ['email' => ' Robert@Example.TEST ', 'currentPassword' => 'secret']));

        $this->assertSame('robert@example.test', $this->userSettings($token, 'bob')['email']);
    }

    public function test_profile_saving_the_own_address_in_another_case_is_allowed(): void
    {
        $token = $this->userBearerToken();
        $this->assertSettingsUpdated($this->updateUserSettings($token, 'bob', ['displayName' => 'Bobby', 'email' => 'BOB@example.test', 'currentPassword' => 'secret']));

        $this->assertSame('bob@example.test', $this->userSettings($token, 'bob')['email']);
    }

    public function test_profile_clearing_the_email_stores_null(): void
    {
        $this->assertSettingsUpdated($this->updateUserSettings($this->userBearerToken(), 'bob', ['email' => '', 'currentPassword' => 'secret']));

        $this->assertNull(Principal::forUsername('bob')?->email);
    }
}
