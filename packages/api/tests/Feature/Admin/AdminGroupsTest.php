<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\ApiRefreshToken;
use App\Models\User;
use App\Services\Admin\AdminRoleWriter;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\LegacyAdministratorsTeam;
use Tests\Support\WgwDatabaseTestCase;

final class AdminGroupsTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;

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

    public function test_admin_can_create_update_and_delete_group(): void
    {
        $token = $this->adminBearerToken();

        $created = $this->adminCreateTeam($token, 'alice', [
            'name' => 'Support Team',
            'displayName' => 'Support Team',
        ]);
        $this->assertAdminSetOk($created);
        $this->assertSame('support-team', $created['created']['new']['id']);

        $this->assertDatabaseHas('calendarinstances', [
            'principaluri' => 'principals/groups/support-team',
            'uri' => 'notes-support-team',
        ], 'wgw');
        $this->assertTrue(is_dir($this->adminDataDirectory().'/files/groups/support-team'));

        $this->assertAdminSetOk($this->adminUpdateTeam($token, 'alice', 'support-team', [
            'displayName' => 'Support',
            'memberIds' => ['bob' => true, 'carol' => true],
        ]));

        $state = $this->withBearer($token)->getJson('/api/v1/admin/state');
        $state->assertOk();
        $groupIds = array_column($state->json('groups'), 'id');
        $this->assertContains('principals/groups/support-team', $groupIds);

        $bob = collect($state->json('users'))->firstWhere('username', 'bob');
        $this->assertIsArray($bob);
        $this->assertContains('principals/groups/support-team', $bob['groups']);

        $groupListing = $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/files/children?path=/groups')
            ->assertOk();
        $groupNames = array_column((array) $groupListing->json('data.files'), 'name');
        $this->assertContains('support-team', $groupNames);

        $groupHome = $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/files/children?path=/groups/support-team')
            ->assertOk();
        // A new Team starts with its default Project, whose folder is the only thing in the Drive.
        $this->assertSame(['Support Team Project'], array_column((array) $groupHome->json('data.files'), 'name'));

        $this->assertAdminSetOk($this->adminDestroyTeam($token, 'alice', 'support-team'));

        $groupIdsAfter = array_column(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('groups'),
            'id',
        );
        $this->assertNotContains('principals/groups/support-team', $groupIdsAfter);
        $this->assertFalse(is_dir($this->adminDataDirectory().'/files/groups/support-team'));
    }

    public function test_the_old_administrators_team_can_be_deleted_without_changing_roles(): void
    {
        $token = $this->adminBearerToken();

        $this->assertAdminSetOk($this->adminDestroyTeam($token, 'alice', 'administrators'));

        $this->assertDatabaseMissing('principals', ['uri' => LegacyAdministratorsTeam::URI], 'wgw');
        $this->withBearer($token)
            ->getJson('/api/v1/admin/state')
            ->assertOk();
    }

    public function test_membership_of_the_old_administrators_team_does_not_change_roles(): void
    {
        $alice = $this->login('alice');

        $this->assertAdminSetOk($this->adminUpdateTeam($alice['access_token'], 'alice', 'administrators', [
            'memberIds' => ['bob' => true],
        ]));

        $this->assertSame(0, (int) ApiRefreshToken::query()
            ->where('token_hash', hash('sha256', $alice['refresh_token']))
            ->value('revoked'));
        $users = collect($this->withBearer($alice['access_token'])->getJson('/api/v1/admin/state')->assertOk()->json('users'));
        $this->assertTrue($users->firstWhere('username', 'alice')['isAdmin']);
        $this->assertFalse($users->firstWhere('username', 'bob')['isAdmin']);
    }

    public function test_removing_the_admin_role_revokes_the_users_refresh_token(): void
    {
        $this->grantAdminRole('bob');

        $alice = $this->login('alice');
        $bob = $this->login('bob');

        $this->assertAdminSetOk($this->adminUpdateUser($bob['access_token'], 'bob', 'alice', [
            'isAdmin' => false,
        ]));

        $aliceHash = hash('sha256', $alice['refresh_token']);
        $bobHash = hash('sha256', $bob['refresh_token']);
        $this->assertSame(1, (int) ApiRefreshToken::query()->where('token_hash', $aliceHash)->value('revoked'));
        $this->assertSame(0, (int) ApiRefreshToken::query()->where('token_hash', $bobHash)->value('revoked'));

        $this->postRefresh($alice['refresh_token'])
            ->assertUnauthorized();
        $this->postRefresh($bob['refresh_token'])
            ->assertOk();
    }

    public function test_admin_cannot_remove_own_admin_role(): void
    {
        $this->grantAdminRole('bob');
        $token = $this->adminBearerToken();

        $error = $this->adminSetError($this->adminUpdateUser($token, 'alice', 'alice', [
            'isAdmin' => false,
            'displayName' => 'Changed',
        ]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('You cannot remove your own administrator access.', $error['description']);

        $this->assertDatabaseHas('users', ['username' => 'alice', 'is_admin' => true], 'wgw');
        $this->assertDatabaseMissing('principals', ['uri' => 'principals/alice', 'displayname' => 'Changed'], 'wgw');
    }

    public function test_the_last_admin_cannot_be_removed(): void
    {
        $error = $this->adminSetError($this->adminDestroyUser($this->adminBearerToken(), 'alice', 'alice'));
        $this->assertSame('forbidden', $error['type']);
        $this->assertSame('The last administrator cannot be removed.', $error['description']);

        try {
            app(AdminRoleWriter::class)->set('alice', false, 'someone-else');
            $this->fail('The last admin lost the role.');
        } catch (\InvalidArgumentException $e) {
            $this->assertSame('The last administrator cannot be removed.', $e->getMessage());
        }
        $this->assertDatabaseHas('users', ['username' => 'alice', 'is_admin' => true], 'wgw');
    }

    public function test_a_disabled_admin_does_not_count_as_another_administrator(): void
    {
        $this->grantAdminRole('bob');
        $token = $this->adminBearerToken();
        User::query()->where('username', 'bob')->update(['enabled' => false]);

        $error = $this->adminSetError($this->adminDestroyUser($token, 'alice', 'alice'));
        $this->assertSame('forbidden', $error['type']);
        $this->assertSame('The last administrator cannot be removed.', $error['description']);
        $this->assertDatabaseHas('users', ['username' => 'alice', 'is_admin' => true], 'wgw');

        $this->assertAdminSetOk($this->adminUpdateUser($token, 'alice', 'bob', ['isAdmin' => false]));
        $this->assertDatabaseHas('users', ['username' => 'bob', 'is_admin' => false], 'wgw');
    }

    public function test_admin_grants_the_role_and_it_takes_effect_on_the_next_sign_in(): void
    {
        $bob = $this->login('bob');
        $this->withBearer($bob['access_token'])
            ->getJson('/api/v1/admin/state')
            ->assertForbidden();

        $this->assertAdminSetOk($this->adminUpdateUser($this->adminBearerToken(), 'alice', 'bob', ['isAdmin' => true]));

        $this->postRefresh($bob['refresh_token'])
            ->assertUnauthorized();
        $this->withBearer($this->login('bob')['access_token'])
            ->getJson('/api/v1/admin/state')
            ->assertOk();
    }

    public function test_admin_creates_a_user_with_the_admin_role(): void
    {
        $token = $this->adminBearerToken();

        $this->assertAdminSetOk($this->adminCreateUser($token, 'alice', [
            'username' => 'dave',
            'password' => 'a-long-password',
            'displayName' => 'Dave',
            'isAdmin' => true,
        ]));
        $this->assertAdminSetOk($this->adminCreateUser($token, 'alice', [
            'username' => 'erin',
            'password' => 'a-long-password',
            'displayName' => 'Erin',
        ]));

        $users = collect($this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'));
        $this->assertTrue($users->firstWhere('username', 'dave')['isAdmin']);
        $this->assertFalse($users->firstWhere('username', 'erin')['isAdmin']);
        $this->assertSame([], $users->firstWhere('username', 'dave')['groups']);
    }

    public function test_admin_can_add_and_remove_one_group_member(): void
    {
        $token = $this->adminBearerToken();

        $this->assertAdminSetOk($this->adminCreateTeam($token, 'alice', [
            'name' => 'Editors',
            'displayName' => 'Editors',
        ]));

        $this->assertAdminSetOk($this->adminSetTeamMember($token, 'alice', 'editors', 'bob'));

        $bob = collect(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'bob');
        $this->assertIsArray($bob);
        $this->assertContains('principals/groups/editors', $bob['groups']);

        $this->assertAdminSetOk($this->adminSetTeamMember($token, 'alice', 'editors', 'bob', false));
        $bob = collect(
            $this->withBearer($token)->getJson('/api/v1/admin/state')->json('users'),
        )->firstWhere('username', 'bob');
        $this->assertIsArray($bob);
        $this->assertNotContains('principals/groups/editors', $bob['groups']);
    }

    public function test_create_fails_without_a_principal_when_the_data_directory_is_read_only(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            $this->markTestSkipped('chmod cannot deny writes to the root user.');
        }

        $files = $this->adminDataDirectory().'/files';
        if (! chmod($files, 0555)) {
            $this->fail('Could not make the data files directory read-only.');
        }

        try {
            $error = $this->adminSetError($this->adminCreateTeam($this->adminBearerToken(), 'alice', [
                'name' => 'read-only-team',
                'displayName' => 'Read Only Team',
            ]));
            $this->assertSame('serverFail', $error['type']);

            $this->assertDatabaseMissing('principals', [
                'uri' => 'principals/groups/read-only-team',
            ], 'wgw');
            $this->assertFalse(is_dir($files.'/groups/read-only-team'));
        } finally {
            chmod($files, 0775);
        }
    }

    /**
     * @return array{access_token: string, refresh_token: string}
     */
    private function login(string $username): array
    {
        $response = $this->postJson('/api/v1/auth/token', [
            'username' => $username,
            'password' => 'secret',
        ])->assertOk();

        return [
            'access_token' => (string) $response->json('access_token'),
            'refresh_token' => $this->refreshCookieValue($response),
        ];
    }
}
