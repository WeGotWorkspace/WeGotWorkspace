<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\User;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\WgwDatabaseTestCase;

final class AdminUsersTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;
    use CalendarExtrasOverJmap;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_admin_can_create_update_and_delete_user(): void
    {
        $token = $this->adminBearerToken();

        $created = $this->adminCreateUser($token, 'alice', [
            'username' => 'dave',
            'password' => 'dave-secret',
            'displayName' => 'Dave',
            'email' => 'dave@example.test',
            'teamIds' => [],
        ]);
        $this->assertAdminSetOk($created);
        $this->assertSame('dave', $created['created']['new']['id']);

        $this->postJson('/api/v1/auth/token', [
            'username' => 'dave',
            'password' => 'dave-secret',
        ])->assertOk();

        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', 'dave', [
            'displayName' => 'Dave Updated',
            'email' => 'dave.updated@example.test',
        ]));

        $state = $this->withBearer($token)->getJson('/api/v1/admin/state');
        $state->assertOk();
        $dave = collect($state->json('users'))->firstWhere('username', 'dave');
        $this->assertIsArray($dave);
        $this->assertSame('Dave Updated', $dave['displayName']);
        $this->assertSame('dave.updated@example.test', $dave['email']);
        $this->assertSame('dave', $dave['username']);
        // The users table keeps no creation time, so there is none to send (#3137).
        $this->assertArrayHasKey('createdAt', $dave);
        $this->assertNull($dave['createdAt']);
        $this->assertTrue($dave['enabled']);

        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', 'dave', [
            'password' => 'new-password12',
        ]));

        $this->postJson('/api/v1/auth/token', [
            'username' => 'dave',
            'password' => 'new-password12',
        ])->assertOk();

        $this->assertAdminSetOk($this->adminDestroyUser($token, 'alice', 'dave'));

        $usernames = array_column(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
            'username',
        );
        $this->assertNotContains('dave', $usernames);
    }

    public function test_deleting_a_user_ends_their_public_availability_link(): void
    {
        $admin = $this->adminBearerToken();
        $create = fn () => $this->assertAdminSetOk($this->adminCreateUser($admin, 'alice', [
            'username' => 'dave',
            'password' => 'dave-secret',
            'displayName' => 'Dave',
            'email' => 'dave@example.test',
            'teamIds' => [],
        ]));
        $login = fn () => (string) $this->postJson('/api/v1/auth/token', [
            'username' => 'dave',
            'password' => 'dave-secret',
        ])->assertOk()->json('access_token');

        $create();
        $link = '/api/v1/calendars/availability/public-link';
        $dave = $login();
        $this->calendarExtrasAs('dave', $dave)->updateSetting('AvailabilitySettings', ['enabled' => true])->assertSucceeded();
        $url = $this->withBearer($dave)->postJson($link)->assertCreated()->json('httpsUrl');
        $feed = '/api/v1/calendars/availability/feeds/'.basename($url);
        $this->get($feed)->assertOk();

        $this->assertAdminSetOk($this->adminDestroyUser($admin, 'alice', 'dave'));
        $this->get($feed)->assertNotFound();

        $create();
        $this->get($feed)->assertNotFound();
        $this->assertSame(['enabled' => false], $this->withBearer($login())->getJson($link)->assertOk()->json());
    }

    public function test_username_is_immutable_on_update(): void
    {
        $token = $this->adminBearerToken();

        // A patch that changes the username is refused as a whole; the rest goes through alone.
        $error = $this->adminSetError($this->adminUpdateUser($token, 'alice', 'bob', [
            'displayName' => 'Robert',
            'username' => 'hacker',
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame(['username'], $error['properties']);
        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', 'bob', ['displayName' => 'Robert']));

        $bob = collect(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'bob');
        $this->assertIsArray($bob);
        $this->assertSame('bob', $bob['username']);
        $this->assertSame('Robert', $bob['displayName']);
    }

    public function test_duplicate_username_returns_bad_request(): void
    {
        $error = $this->adminSetError($this->adminCreateUser($this->adminBearerToken(), 'alice', [
            'username' => 'bob',
            'password' => 'another-secret',
            'displayName' => 'Duplicate Bob',
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('That username is already taken.', $error['description']);
    }

    public function test_short_password_returns_bad_request(): void
    {
        $token = $this->adminBearerToken();

        $error = $this->adminSetError($this->adminCreateUser($token, 'alice', [
            'username' => 'dave',
            'password' => 'short',
            'displayName' => 'Dave',
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('Use a password of at least 10 characters.', $error['description']);

        $error = $this->adminSetError($this->adminUpdateUser($token, 'alice', 'bob', [
            'password' => 'short',
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('Use a password of at least 10 characters.', $error['description']);
    }

    public function test_missing_required_fields_on_create_returns_bad_request(): void
    {
        $error = $this->adminSetError($this->adminCreateUser($this->adminBearerToken(), 'alice', [
            'displayName' => 'No Credentials',
        ]));
        $this->assertSame('invalidProperties', $error['type']);
    }

    public function test_invalid_username_format_returns_bad_request(): void
    {
        foreach (['INVALID', 'not valid!'] as $username) {
            $error = $this->adminSetError($this->adminCreateUser($this->adminBearerToken(), 'alice', [
                'username' => $username,
                'password' => 'valid-password',
            ]));
            $this->assertSame('invalidProperties', $error['type'], $username);
        }
        $this->assertFalse(User::query()->where('username', 'invalid')->exists());
    }

    public function test_admin_can_disable_and_reenable_user(): void
    {
        $token = $this->adminBearerToken();
        $bobTokenResponse = $this->postJson('/api/v1/auth/token', [
            'username' => 'bob',
            'password' => 'secret',
        ]);
        $bobTokenResponse->assertOk();
        $bobAccess = (string) $bobTokenResponse->json('access_token');
        $bobRefresh = $this->refreshCookieValue($bobTokenResponse);

        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', 'bob', [
            'enabled' => false,
        ]));

        $bob = collect(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'bob');
        $this->assertIsArray($bob);
        $this->assertFalse($bob['enabled']);

        $this->postJson('/api/v1/auth/token', [
            'username' => 'bob',
            'password' => 'secret',
        ])
            ->assertUnauthorized()
            ->assertJson([
                'detail' => 'Invalid credentials.',
                'code' => 'unauthorized',
            ]);

        $this->withBearer($bobAccess)->getJson('/api/v1/me')->assertUnauthorized();

        $this->postRefresh($bobRefresh)->assertUnauthorized();

        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', 'bob', [
            'enabled' => true,
        ]));

        $this->postJson('/api/v1/auth/token', [
            'username' => 'bob',
            'password' => 'secret',
        ])->assertOk();

        $restored = collect(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'bob');
        $this->assertIsArray($restored);
        $this->assertTrue($restored['enabled']);
    }

    public function test_admin_cannot_disable_self(): void
    {
        $error = $this->adminSetError($this->adminUpdateUser($this->adminBearerToken(), 'alice', 'alice', [
            'enabled' => false,
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('You cannot disable your own account.', $error['description']);

        $alice = collect(
            $this->withBearer($this->adminBearerToken())->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'alice');
        $this->assertIsArray($alice);
        $this->assertTrue($alice['enabled']);
    }

    public function test_refused_self_disable_leaves_email_and_display_name_unchanged(): void
    {
        $before = collect(
            $this->withBearer($this->adminBearerToken())->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'alice');
        $this->assertIsArray($before);

        $error = $this->adminSetError($this->adminUpdateUser($this->adminBearerToken(), 'alice', 'alice', [
            'email' => 'alice-new@example.test',
            'displayName' => 'Alice Renamed',
            'enabled' => false,
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('You cannot disable your own account.', $error['description']);

        $after = collect(
            $this->withBearer($this->adminBearerToken())->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'alice');
        $this->assertIsArray($after);
        $this->assertSame($before['email'] ?? null, $after['email'] ?? null);
        $this->assertSame($before['displayName'] ?? null, $after['displayName'] ?? null);
    }
}
