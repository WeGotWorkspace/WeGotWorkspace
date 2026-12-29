<?php

declare(strict_types=1);

namespace Tests\Feature\Settings;

use App\Models\Principal;
use App\Models\User;
use App\Services\Auth\LoginRateLimiter;
use Tests\Support\SettingsOverJmap;
use Tests\Support\SettingsTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The profile over JMAP (`UserSettings`, #3221): what `GET /settings/state` and
 * `PUT /settings/profile` covered before, with the same checks.
 */
final class SettingsProfileTest extends WgwDatabaseTestCase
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

    public function test_settings_get_returns_profile_fields_for_authenticated_user(): void
    {
        $settings = $this->userSettings($this->userBearerToken(), 'bob');

        $this->assertSame('singleton', $settings['id']);
        $this->assertSame('bob', $settings['username']);
        $this->assertSame('Bob', $settings['displayName']);
        $this->assertSame('bob@example.test', $settings['email']);
        $this->assertSame(User::ORIGIN_LOCAL, $settings['origin']);
        $this->assertFalse($settings['projectCollaborator']);
        $this->assertArrayNotHasKey('password', $settings);
    }

    public function test_each_user_sees_own_profile_fields_only(): void
    {
        $this->assertSame('bob', $this->userSettings($this->userBearerToken(), 'bob')['username']);

        $alice = $this->userSettings($this->adminBearerToken(), 'alice');
        $this->assertSame('alice', $alice['username']);
        $this->assertSame('Alice', $alice['displayName']);
        $this->assertSame('alice@example.test', $alice['email']);
    }

    public function test_another_users_account_is_not_found_for_get_changes_and_set(): void
    {
        $token = $this->userBearerToken();
        $response = $this->settingsJmap($token, [
            ['UserSettings/get', ['accountId' => 'alice', 'ids' => null], 'g'],
            ['UserSettings/changes', ['accountId' => 'alice', 'sinceState' => 'x'], 'c'],
            ['UserSettings/set', ['accountId' => 'alice', 'update' => ['singleton' => ['displayName' => 'Mallory']]], 's'],
        ])->assertOk();

        foreach ([0, 1, 2] as $index) {
            $this->assertSame('error', $response->json("methodResponses.$index.0"));
            $this->assertSame('accountNotFound', $response->json("methodResponses.$index.1.type"));
        }
        $this->assertSame('Alice', $this->userSettings($this->adminBearerToken(), 'alice')['displayName']);
    }

    public function test_only_the_singleton_id_exists(): void
    {
        $response = $this->settingsJmap($this->userBearerToken(), [
            ['UserSettings/get', ['accountId' => 'bob', 'ids' => ['singleton', 'alice']], 'g'],
        ])->assertOk();

        $this->assertSame(['alice'], $response->json('methodResponses.0.1.notFound'));
        $this->assertCount(1, (array) $response->json('methodResponses.0.1.list'));
    }

    public function test_create_and_destroy_are_refused_as_singleton(): void
    {
        $response = $this->settingsJmap($this->userBearerToken(), [
            ['UserSettings/set', ['accountId' => 'bob', 'create' => ['n1' => ['displayName' => 'X']], 'destroy' => ['singleton']], 's'],
        ])->assertOk();

        $this->assertSame('singleton', $response->json('methodResponses.0.1.notCreated.n1.type'));
        $this->assertSame('singleton', $response->json('methodResponses.0.1.notDestroyed.singleton.type'));
    }

    public function test_save_display_name_and_email_persists_and_moves_the_state(): void
    {
        $token = $this->userBearerToken();
        $before = $this->settingsJmap($token, [['UserSettings/get', ['accountId' => 'bob', 'ids' => null], 'g']])
            ->json('methodResponses.0.1.state');

        $set = $this->updateUserSettings($token, 'bob', [
            'displayName' => 'Robert',
            'email' => 'robert@example.test',
            'currentPassword' => 'secret',
        ]);
        $this->assertSettingsUpdated($set);
        $this->assertSame($before, $set['oldState']);
        $this->assertNotSame($before, $set['newState']);

        $settings = $this->userSettings($token, 'bob');
        $this->assertSame('Robert', $settings['displayName']);
        $this->assertSame('robert@example.test', $settings['email']);

        $changes = $this->settingsJmap($token, [['UserSettings/changes', ['accountId' => 'bob', 'sinceState' => $before], 'c']])->assertOk();
        $this->assertSame(['singleton'], $changes->json('methodResponses.0.1.updated'));
        $this->assertSame($set['newState'], $changes->json('methodResponses.0.1.newState'));

        $none = $this->settingsJmap($token, [['UserSettings/changes', ['accountId' => 'bob', 'sinceState' => $set['newState']], 'c']])->assertOk();
        $this->assertSame([], $none->json('methodResponses.0.1.updated'));
    }

    public function test_if_in_state_that_is_not_current_is_a_state_mismatch(): void
    {
        $response = $this->settingsJmap($this->userBearerToken(), [
            ['UserSettings/set', ['accountId' => 'bob', 'ifInState' => 'stale', 'update' => ['singleton' => ['displayName' => 'X']]], 's'],
        ])->assertOk();

        $this->assertSame('stateMismatch', $response->json('methodResponses.0.1.type'));
    }

    public function test_username_and_other_read_only_properties_cannot_be_changed(): void
    {
        $token = $this->userBearerToken();

        $error = $this->settingsSetError($this->updateUserSettings($token, 'bob', [
            'displayName' => 'Robert',
            'username' => 'hacker',
            'isAdmin' => true,
        ]));

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['username', 'isAdmin'], $error['properties']);
        $settings = $this->userSettings($token, 'bob');
        $this->assertSame('bob', $settings['username']);
        $this->assertSame('Bob', $settings['displayName']);
        $this->assertFalse($settings['isAdmin']);
    }

    public function test_cleared_display_name_falls_back_to_username(): void
    {
        $principal = Principal::forUsername('bob');
        $this->assertNotNull($principal);
        $principal->displayname = null;
        $principal->save();

        $this->assertSame('bob', $this->userSettings($this->userBearerToken(), 'bob')['displayName']);
    }

    public function test_password_change_allows_login_with_new_password(): void
    {
        $this->assertSettingsUpdated($this->updateUserSettings($this->userBearerToken(), 'bob', [
            'password' => 'newpassword12',
            'currentPassword' => 'secret',
        ]));

        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'newpassword12'])->assertOk();
        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])->assertUnauthorized();
    }

    public function test_short_password_is_invalid(): void
    {
        $error = $this->settingsSetError($this->updateUserSettings($this->userBearerToken(), 'bob', [
            'password' => 'short',
            'currentPassword' => 'secret',
        ]));

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['password'], $error['properties']);
        $this->assertSame('The password field must be at least 10 characters.', $error['description']);
    }

    public function test_profile_update_without_password_leaves_existing_password_unchanged(): void
    {
        $this->assertSettingsUpdated($this->updateUserSettings($this->userBearerToken(), 'bob', ['displayName' => 'Bob Updated']));

        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])->assertOk();
    }

    public function test_oversized_display_name_is_invalid(): void
    {
        $error = $this->settingsSetError($this->updateUserSettings($this->userBearerToken(), 'bob', [
            'displayName' => str_repeat('a', 256),
        ]));

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['displayName'], $error['properties']);
    }

    public function test_password_change_without_current_password_is_rejected(): void
    {
        $error = $this->settingsSetError($this->updateUserSettings($this->userBearerToken(), 'bob', ['password' => 'newpassword12']));

        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['currentPassword'], $error['properties']);
        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])->assertOk();
    }

    public function test_password_change_with_wrong_current_password_is_rejected(): void
    {
        $error = $this->settingsSetError($this->updateUserSettings($this->userBearerToken(), 'bob', [
            'password' => 'newpassword12',
            'currentPassword' => 'not-the-password',
        ]));

        $this->assertSame('forbidden', $error['type']);
        $this->assertSame('current_password_invalid', $error['code']);
        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])->assertOk();
    }

    public function test_email_change_without_current_password_is_rejected(): void
    {
        $token = $this->userBearerToken();

        $this->assertSame('invalidProperties', $this->settingsSetError($this->updateUserSettings($token, 'bob', ['email' => 'stolen@example.test']))['type']);

        $this->assertSame('bob@example.test', $this->userSettings($token, 'bob')['email']);
    }

    public function test_email_change_with_wrong_current_password_is_rejected(): void
    {
        $token = $this->userBearerToken();

        $error = $this->settingsSetError($this->updateUserSettings($token, 'bob', [
            'email' => 'stolen@example.test',
            'currentPassword' => 'not-the-password',
        ]));

        $this->assertSame('current_password_invalid', $error['code']);
        $this->assertSame('bob@example.test', $this->userSettings($token, 'bob')['email']);
    }

    public function test_clearing_email_without_current_password_is_rejected(): void
    {
        $token = $this->userBearerToken();

        $error = $this->settingsSetError($this->updateUserSettings($token, 'bob', ['email' => '']));

        $this->assertSame('forbidden', $error['type']);
        $this->assertSame('current_password_invalid', $error['code']);
        $this->assertSame('bob@example.test', $this->userSettings($token, 'bob')['email']);
    }

    /**
     * Refresh tokens are revoked, including the caller's, and access JWTs minted
     * before the change are refused at once: they carry the old access_token_epoch (#2315).
     */
    public function test_password_change_ends_existing_access_and_refresh_tokens(): void
    {
        $caller = $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])->assertOk();
        $access = (string) $caller->json('access_token');
        $refresh = $this->refreshCookieValue($caller);
        $other = $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])->assertOk();
        $otherAccess = (string) $other->json('access_token');
        $otherRefresh = $this->refreshCookieValue($other);
        $epochBefore = (int) User::query()->where('username', 'bob')->value('access_token_epoch');

        $this->assertSettingsUpdated($this->updateUserSettings($access, 'bob', [
            'password' => 'newpassword12',
            'currentPassword' => 'secret',
        ]));

        $this->assertSame($epochBefore + 1, (int) User::query()->where('username', 'bob')->value('access_token_epoch'));
        $this->postRefresh($refresh)->assertUnauthorized();
        $this->postRefresh($otherRefresh)->assertUnauthorized();
        $this->settingsJmap($access, [['UserSettings/get', ['accountId' => 'bob'], 'g']])->assertUnauthorized();
        $this->settingsJmap($otherAccess, [['UserSettings/get', ['accountId' => 'bob'], 'g']])->assertUnauthorized();
    }

    public function test_wrong_current_password_shares_the_login_rate_limit(): void
    {
        $token = $this->userBearerToken();
        $this->enableLoginThrottle();

        for ($attempt = 0; $attempt < LoginRateLimiter::USER_IP_LIMIT; $attempt++) {
            $this->assertSame('current_password_invalid', $this->settingsSetError($this->updateUserSettings($token, 'bob', [
                'password' => 'newpassword12',
                'currentPassword' => 'not-the-password',
            ]))['code']);
        }

        $error = $this->settingsSetError($this->updateUserSettings($token, 'bob', [
            'password' => 'newpassword12',
            'currentPassword' => 'secret',
        ]));
        $this->assertSame('rateLimit', $error['type']);
        $this->assertSame('throttled', $error['code']);
        $this->assertGreaterThan(0, $error['retryAfter']);

        $this->postJson('/api/v1/auth/token', ['username' => 'bob', 'password' => 'secret'])
            ->assertStatus(429)
            ->assertJsonPath('code', 'throttled');

        putenv('WGW_DISABLE_LOGIN_THROTTLE=1');
        $_ENV['WGW_DISABLE_LOGIN_THROTTLE'] = '1';
    }

    private function enableLoginThrottle(): void
    {
        putenv('WGW_DISABLE_LOGIN_THROTTLE');
        unset($_ENV['WGW_DISABLE_LOGIN_THROTTLE'], $_SERVER['WGW_DISABLE_LOGIN_THROTTLE']);
    }
}
