<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use Tests\Support\AdminTestFixtures;
use Tests\Support\Calendars\CalendarExtrasOverJmap;
use Tests\Support\WgwDatabaseTestCase;

final class AdminUsersTest extends WgwDatabaseTestCase
{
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

        $this->withBearer($token)
            ->postJson('/api/v1/admin/users', [
                'username' => 'dave',
                'password' => 'dave-secret',
                'displayName' => 'Dave',
                'email' => 'dave@example.test',
                'groups' => [],
            ])
            ->assertNoContent();

        $this->postJson('/api/v1/auth/token', [
            'username' => 'dave',
            'password' => 'dave-secret',
        ])->assertOk();

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/dave', [
                'displayName' => 'Dave Updated',
                'email' => 'dave.updated@example.test',
            ])
            ->assertNoContent();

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

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/dave', [
                'password' => 'new-password12',
            ])
            ->assertNoContent();

        $this->postJson('/api/v1/auth/token', [
            'username' => 'dave',
            'password' => 'new-password12',
        ])->assertOk();

        $this->withBearer($token)
            ->deleteJson('/api/v1/admin/users/dave')
            ->assertNoContent();

        $usernames = array_column(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
            'username',
        );
        $this->assertNotContains('dave', $usernames);
    }

    public function test_deleting_a_user_ends_their_public_availability_link(): void
    {
        $admin = $this->adminBearerToken();
        $create = fn () => $this->withBearer($admin)->postJson('/api/v1/admin/users', [
            'username' => 'dave',
            'password' => 'dave-secret',
            'displayName' => 'Dave',
            'email' => 'dave@example.test',
            'groups' => [],
        ])->assertNoContent();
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

        $this->withBearer($admin)->deleteJson('/api/v1/admin/users/dave')->assertNoContent();
        $this->get($feed)->assertNotFound();

        $create();
        $this->get($feed)->assertNotFound();
        $this->assertSame(['enabled' => false], $this->withBearer($login())->getJson($link)->assertOk()->json());
    }

    public function test_username_is_immutable_on_update(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/bob', [
                'displayName' => 'Robert',
                'username' => 'hacker',
            ])
            ->assertNoContent();

        $bob = collect(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'bob');
        $this->assertIsArray($bob);
        $this->assertSame('bob', $bob['username']);
        $this->assertSame('Robert', $bob['displayName']);
    }

    public function test_duplicate_username_returns_bad_request(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', [
                'username' => 'bob',
                'password' => 'another-secret',
                'displayName' => 'Duplicate Bob',
            ])
            ->assertBadRequest()
            ->assertJsonPath('error', 'That username is already taken.');
    }

    public function test_short_password_returns_bad_request(): void
    {
        $token = $this->adminBearerToken();

        $this->withBearer($token)
            ->postJson('/api/v1/admin/users', [
                'username' => 'dave',
                'password' => 'short',
                'displayName' => 'Dave',
            ])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request');

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/bob', [
                'password' => 'short',
            ])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request');
    }

    public function test_missing_required_fields_on_create_returns_bad_request(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', [
                'displayName' => 'No Credentials',
            ])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request');
    }

    public function test_invalid_username_format_returns_bad_request(): void
    {
        $this->withBearer($this->adminBearerToken())
            ->postJson('/api/v1/admin/users', [
                'username' => 'INVALID',
                'password' => 'valid-password',
            ])
            ->assertBadRequest()
            ->assertJsonPath('code', 'bad_request');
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

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/bob', [
                'enabled' => false,
            ])
            ->assertNoContent();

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
                'error' => 'Invalid credentials.',
                'code' => 'unauthorized',
            ]);

        $this->withBearer($bobAccess)->getJson('/api/v1/me')->assertUnauthorized();

        $this->postRefresh($bobRefresh)->assertUnauthorized();

        $this->withBearer($token)
            ->patchJson('/api/v1/admin/users/bob', [
                'enabled' => true,
            ])
            ->assertNoContent();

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
        $this->withBearer($this->adminBearerToken())
            ->patchJson('/api/v1/admin/users/alice', [
                'enabled' => false,
            ])
            ->assertBadRequest()
            ->assertJsonPath('error', 'You cannot disable your own account.');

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

        $this->withBearer($this->adminBearerToken())
            ->patchJson('/api/v1/admin/users/alice', [
                'email' => 'alice-new@example.test',
                'displayName' => 'Alice Renamed',
                'enabled' => false,
            ])
            ->assertBadRequest()
            ->assertJsonPath('error', 'You cannot disable your own account.');

        $after = collect(
            $this->withBearer($this->adminBearerToken())->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'alice');
        $this->assertIsArray($after);
        $this->assertSame($before['email'] ?? null, $after['email'] ?? null);
        $this->assertSame($before['displayName'] ?? null, $after['displayName'] ?? null);
    }
}
