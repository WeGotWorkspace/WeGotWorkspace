<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Http\Middleware\AuthenticateWgwApi;
use App\Models\Principal;
use App\Models\User;
use App\Services\Auth\AdminRoleResolver;
use App\Services\Auth\AuthTokenService;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Native\NativeDeviceSessions;
use App\Services\Teams\TeamRoles;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Users and Teams over JMAP (urn:wgw:jmap:admin, #3230): only an admin sees the capability;
 * get, query, changes and set do what the REST admin routes did, and every write moves the
 * type's state.
 *
 * alice is the admin, bob a member, carol a Team admin of `ops`.
 */
final class JmapAdminDirectoryTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;

    private string $admin = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $ops = $this->seedWgwGroup('principals/groups/ops', 'Ops');
        $carol = Principal::forUsername('carol');
        $this->assertNotNull($carol);
        $this->addPrincipalToGroup($ops, $carol);
        app(TeamRoles::class)->appoint('ops', 'carol');
        $this->admin = $this->adminBearerToken();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_only_an_admin_session_has_the_capability(): void
    {
        $session = $this->withBearer($this->admin)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayHasKey(JmapCapabilities::ADMIN, (array) $session->json('capabilities'));
        $this->assertSame('alice', $session->json('primaryAccounts')[JmapCapabilities::ADMIN] ?? null);
        $this->assertSame(JmapCapabilities::ADMIN, $session->json('capabilities')['https://wegotworkspace.org/jmap/methods']['methods']['AdminUser/set'] ?? null);

        foreach (['bob', 'carol'] as $user) {
            $session = $this->withBearer($this->issueBearerTokenFor($user))->getJson('/api/v1/jmap/session')->assertOk();
            $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, (array) $session->json('capabilities'), $user);
            $this->assertArrayNotHasKey('AdminUser/get', (array) $session->json('capabilities')['https://wegotworkspace.org/jmap/methods']['methods'], $user);
        }
    }

    public function test_a_member_and_a_team_admin_are_refused(): void
    {
        foreach (['bob', 'carol'] as $user) {
            $token = $this->issueBearerTokenFor($user);
            $this->adminJmap($token, [['AdminUser/get', ['accountId' => $user, 'ids' => null], 'g']])
                ->assertStatus(400)
                ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
            $this->adminJmap($token, [['AdminTeam/set', ['accountId' => $user, 'destroy' => ['ops']], 's']])
                ->assertStatus(400)
                ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
            // Without the capability in `using`, the methods do not exist for them either.
            $this->withBearer($token)->postJson('/api/v1/jmap', [
                'using' => [JmapCapabilities::CORE],
                'methodCalls' => [['AdminUser/set', ['accountId' => $user, 'update' => [$user => ['isAdmin' => true]]], 's']],
            ])->assertOk()->assertJsonPath('methodResponses.0.1.type', 'unknownMethod');
            $this->assertSame([], app(JmapPushStateResolver::class)->enabledTypes(['AdminUser', 'AdminTeam'], $user), $user);
        }
        $this->assertFalse(User::query()->where('username', 'bob')->value('is_admin'));
        $this->assertNotNull(Principal::query()->where('uri', 'principals/groups/ops')->first());
        // Outside a request there is no token to narrow the check.
        request()->attributes->remove(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        $this->assertSame(['AdminUser', 'AdminTeam'], app(JmapPushStateResolver::class)->enabledTypes(['AdminUser', 'AdminTeam'], 'alice'));
    }

    public function test_a_native_device_token_of_an_admin_has_no_admin_capability(): void
    {
        $deviceId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
        app(NativeDeviceSessions::class)->register($deviceId, 'alice', 'client', 'Phone');
        $tokens = app(AuthTokenService::class)->issueForDevice('alice', $deviceId, 0);
        $this->assertSame('user', $tokens['role']);
        $token = $tokens['access_token'];

        $session = $this->withBearer($token)->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayNotHasKey(JmapCapabilities::ADMIN, (array) $session->json('capabilities'));
        $this->assertSame([], app(JmapPushStateResolver::class)->enabledTypes(['AdminUser', 'AdminTeam'], 'alice'));

        $this->adminJmap($token, [['AdminUser/get', ['accountId' => 'alice', 'ids' => null], 'g']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    public function test_another_users_request_does_not_narrow_an_admins_push_types(): void
    {
        // bob's write resolves alice's push states inside bob's request; bob's `user` token
        // says nothing about alice's, so she keeps her admin types.
        request()->attributes->set(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE, ['username' => 'bob', 'role' => 'user']);
        $this->assertSame(['AdminUser', 'AdminTeam'], app(JmapPushStateResolver::class)->enabledTypes(['AdminUser', 'AdminTeam'], 'alice'));

        // Her own `user` (device) token still narrows it.
        request()->attributes->set(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE, ['username' => 'alice', 'role' => 'user']);
        $this->assertSame([], app(JmapPushStateResolver::class)->enabledTypes(['AdminUser', 'AdminTeam'], 'alice'));
    }

    public function test_a_removed_admin_loses_the_capability_at_once(): void
    {
        $this->grantAdminRole('bob');
        $token = $this->issueBearerTokenFor('bob');
        $this->adminCall($token, 'bob', 'AdminUser/get', ['ids' => ['bob']]);

        User::query()->where('username', 'bob')->update(['is_admin' => false]);
        $this->forgetAdminRoles();

        $this->adminJmap($token, [['AdminUser/get', ['accountId' => 'bob', 'ids' => ['bob']], 'g']])->assertStatus(400);
    }

    /**
     * The dedicated push state test for the `adminusers` and `adminteams` sources
     * ({@see PushSourceConformanceTest}): a write moves the admin's push state of that type only,
     * a member change made outside JMAP moves it too, and a non-admin has no admin type at all.
     */
    public function test_a_write_moves_the_admin_push_state(): void
    {
        $push = fn (): array => app()->make(JmapPushStateResolver::class)->resolve('alice', ['AdminUser', 'AdminTeam'])['states'];
        $before = $push();
        $this->assertSame($before, $push());

        $this->assertAdminSetOk($this->adminCreateUser($this->admin, 'alice', ['username' => 'dora', 'password' => 'secret-pass-123']));
        $afterUser = $push();
        $this->assertNotSame($before['AdminUser'], $afterUser['AdminUser']);
        $this->assertSame($before['AdminTeam'], $afterUser['AdminTeam']);

        app(TeamRoles::class)->dismiss('ops', 'carol');
        $afterRole = $push();
        $this->assertNotSame($afterUser['AdminTeam'], $afterRole['AdminTeam']);

        // The event source asks for enabledTypes first: a member gets no admin type to resolve.
        $memberTypes = app()->make(JmapPushStateResolver::class)->enabledTypes(null, 'bob');
        $this->assertNotContains('AdminUser', $memberTypes);
        $this->assertNotContains('AdminTeam', $memberTypes);
    }

    public function test_get_and_query_list_users_and_teams(): void
    {
        $users = $this->adminRecords($this->admin, 'alice', 'AdminUser');
        $this->assertSame(['alice', 'bob', 'carol'], array_keys($users));
        $this->assertSame(['ops' => true], $users['carol']['teamIds']);
        $this->assertSame('Carol', $users['carol']['displayName']);
        $this->assertSame('carol@example.test', $users['carol']['email']);
        $this->assertTrue($users['alice']['isAdmin']);
        $this->assertFalse($users['bob']['mfaEnabled']);
        $this->assertArrayNotHasKey('password', $users['bob']);

        $teams = $this->adminRecords($this->admin, 'alice', 'AdminTeam');
        $this->assertSame(['carol' => true], $teams['ops']['memberIds']);
        $this->assertSame(['carol' => true], $teams['ops']['teamAdminIds']);
        $this->assertSame('Ops', $teams['ops']['displayName']);
        $this->assertSame(0, $teams['ops']['projectCount']);

        $page = $this->adminCall($this->admin, 'alice', 'AdminUser/query', ['position' => 1, 'limit' => 1]);
        $this->assertSame(['bob'], $page['ids']);
        $this->assertSame(3, $page['total']);
        $this->assertSame(1, $page['position']);
        $this->assertFalse($page['canCalculateChanges']);

        $response = $this->adminJmap($this->admin, [
            ['AdminUser/query', ['accountId' => 'alice', 'limit' => 2], 'q'],
            ['AdminUser/get', ['accountId' => 'alice', '#ids' => ['resultOf' => 'q', 'name' => 'AdminUser/query', 'path' => '/ids'], 'properties' => ['username']], 'g'],
        ])->assertOk();
        $this->assertSame([['id' => 'alice', 'username' => 'alice'], ['id' => 'bob', 'username' => 'bob']], $response->json('methodResponses.1.1.list'));
    }

    public function test_an_empty_id_set_is_an_object(): void
    {
        $response = $this->adminJmap($this->admin, [['AdminUser/get', ['accountId' => 'alice', 'ids' => ['bob']], 'g']])->assertOk();

        $this->assertStringContainsString('"teamIds":{}', (string) $response->getContent());
    }

    public function test_user_create_update_and_destroy_move_the_state(): void
    {
        $start = (string) $this->adminCall($this->admin, 'alice', 'AdminUser/get', ['ids' => []])['state'];

        $set = $this->adminCreateUser($this->admin, 'alice', [
            'username' => 'dave',
            'password' => 'a-long-password',
            'displayName' => 'Dave',
            'email' => 'dave@example.test',
            'teamIds' => ['ops' => true],
            'isAdmin' => false,
        ]);
        $this->assertAdminSetOk($set);
        $this->assertSame($start, $set['oldState']);
        $this->assertNotSame($start, $set['newState']);
        $this->assertSame('dave', $set['created']['new']['id']);
        $this->assertSame(['ops' => true], $set['created']['new']['teamIds']);
        $this->assertTrue(User::query()->where('username', 'dave')->exists());

        $changes = $this->adminCall($this->admin, 'alice', 'AdminUser/changes', ['sinceState' => $start]);
        $this->assertSame(['dave'], $changes['created']);
        $this->assertSame([], $changes['updated']);
        $this->assertSame($set['newState'], $changes['newState']);
        // The Team gained a member: its own state moved too.
        $this->assertSame(['carol' => true, 'dave' => true], $this->adminRecords($this->admin, 'alice', 'AdminTeam')['ops']['memberIds']);

        $set = $this->adminUpdateUser($this->admin, 'alice', 'dave', [
            'displayName' => 'David',
            'teamIds/ops' => null,
            'enabled' => false,
            'password' => 'another-long-password',
        ]);
        $this->assertAdminSetOk($set);
        $dave = $this->adminRecords($this->admin, 'alice', 'AdminUser')['dave'];
        $this->assertSame('David', $dave['displayName']);
        $this->assertSame([], $dave['teamIds']);
        $this->assertFalse($dave['enabled']);
        $this->assertTrue(password_verify('another-long-password', (string) User::query()->where('username', 'dave')->value('digest')));
        $changes = $this->adminCall($this->admin, 'alice', 'AdminUser/changes', ['sinceState' => $changes['newState']]);
        $this->assertSame(['dave'], $changes['updated']);

        $set = $this->adminDestroyUser($this->admin, 'alice', 'dave');
        $this->assertAdminSetOk($set);
        $this->assertSame(['dave'], $set['destroyed']);
        $this->assertFalse(User::query()->where('username', 'dave')->exists());
        $changes = $this->adminCall($this->admin, 'alice', 'AdminUser/changes', ['sinceState' => $changes['newState']]);
        $this->assertSame(['dave'], $changes['destroyed']);
    }

    public function test_a_change_by_another_path_moves_the_state(): void
    {
        $start = (string) $this->adminCall($this->admin, 'alice', 'AdminUser/get', ['ids' => []])['state'];
        Principal::query()->where('uri', 'principals/bob')->update(['displayname' => 'Robert']);

        $changes = $this->adminCall($this->admin, 'alice', 'AdminUser/changes', ['sinceState' => $start]);

        $this->assertSame(['bob'], $changes['updated']);
    }

    public function test_max_changes_pages_the_diff(): void
    {
        $start = (string) $this->adminCall($this->admin, 'alice', 'AdminUser/get', ['ids' => []])['state'];
        Principal::query()->whereIn('uri', ['principals/bob', 'principals/carol'])->update(['displayname' => 'Someone']);

        $first = $this->adminCall($this->admin, 'alice', 'AdminUser/changes', ['sinceState' => $start, 'maxChanges' => 1]);
        $this->assertSame(['bob'], $first['updated']);
        $this->assertTrue($first['hasMoreChanges']);
        $second = $this->adminCall($this->admin, 'alice', 'AdminUser/changes', ['sinceState' => $first['newState'], 'maxChanges' => 1]);
        $this->assertSame(['carol'], $second['updated']);
        $this->assertFalse($second['hasMoreChanges']);
    }

    public function test_an_unknown_state_cannot_calculate_changes(): void
    {
        $response = $this->adminJmap($this->admin, [['AdminTeam/changes', ['accountId' => 'alice', 'sinceState' => '0000000000000000'], 'c']])->assertOk();

        $this->assertSame('error', $response->json('methodResponses.0.0'));
        $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.0.1.type'));
    }

    public function test_refusals_keep_the_service_message(): void
    {
        $error = $this->adminSetError($this->adminUpdateUser($this->admin, 'alice', 'alice', ['enabled' => false]));
        $this->assertSame('invalidProperties', $error['type']);
        $this->assertSame('You cannot disable your own account.', $error['description']);

        $error = $this->adminSetError($this->adminCreateUser($this->admin, 'alice', ['username' => 'bob', 'password' => 'a-long-password']));
        $this->assertSame('That username is already taken.', $error['description']);

        $error = $this->adminSetError($this->adminCreateUser($this->admin, 'alice', ['username' => 'erin', 'password' => 'short']));
        $this->assertSame('Use a password of at least 10 characters.', $error['description']);

        $error = $this->adminSetError($this->adminUpdateUser($this->admin, 'alice', 'bob', ['email' => 'alice@example.test']));
        $this->assertSame('invalidProperties', $error['type']);

        $error = $this->adminSetError($this->adminUpdateUser($this->admin, 'alice', 'bob', ['createdAt' => '2020-01-01T00:00:00Z']));
        $this->assertSame(['createdAt'], $error['properties']);

        $error = $this->adminSetError($this->adminUpdateUser($this->admin, 'alice', 'bob', ['mfaEnabled' => true]));
        $this->assertSame('Only the user can turn on two-factor sign-in.', $error['description']);

        $error = $this->adminSetError($this->adminDestroyUser($this->admin, 'alice', 'alice'));
        $this->assertSame('forbidden', $error['type']);
        $this->assertSame('The last administrator cannot be removed.', $error['description']);

        $error = $this->adminSetError($this->adminResetMfa($this->admin, 'alice', 'nobody'));
        $this->assertSame('notFound', $error['type']);
    }

    public function test_team_create_members_and_destroy(): void
    {
        $start = (string) $this->adminCall($this->admin, 'alice', 'AdminTeam/get', ['ids' => []])['state'];

        $set = $this->adminCreateTeam($this->admin, 'alice', ['displayName' => 'Support Team']);
        $this->assertAdminSetOk($set);
        $this->assertSame('support-team', $set['created']['new']['id']);
        $this->assertDatabaseHas('calendarinstances', ['principaluri' => 'principals/groups/support-team', 'uri' => 'notes-support-team'], 'wgw');
        $this->assertTrue(is_dir($this->adminDataDirectory().'/files/groups/support-team'));

        $this->assertAdminSetOk($this->adminSetTeamMember($this->admin, 'alice', 'support-team', 'bob'));
        $this->assertAdminSetOk($this->adminSetTeamMember($this->admin, 'alice', 'support-team', 'carol'));
        $this->assertAdminSetOk($this->adminSetTeamMember($this->admin, 'alice', 'support-team', 'carol', false));
        $this->assertAdminSetOk($this->adminUpdateTeam($this->admin, 'alice', 'support-team', ['displayName' => 'Support']));
        $team = $this->adminRecords($this->admin, 'alice', 'AdminTeam')['support-team'];
        $this->assertSame(['bob' => true], $team['memberIds']);
        $this->assertSame('Support', $team['displayName']);
        $this->assertSame(['support-team' => true], $this->adminRecords($this->admin, 'alice', 'AdminUser')['bob']['teamIds']);

        $changes = $this->adminCall($this->admin, 'alice', 'AdminTeam/changes', ['sinceState' => $start]);
        $this->assertSame(['support-team'], $changes['created']);

        $error = $this->adminSetError($this->adminUpdateTeam($this->admin, 'alice', 'support-team', ['teamAdminIds/bob' => true]));
        $this->assertSame(['teamAdminIds'], $error['properties']);
        $error = $this->adminSetError($this->adminCreateTeam($this->admin, 'alice', ['name' => 'support-team']));
        $this->assertSame('That team already exists.', $error['description']);

        $set = $this->adminDestroyTeam($this->admin, 'alice', 'support-team');
        $this->assertAdminSetOk($set);
        $this->assertNull(Principal::query()->where('uri', 'principals/groups/support-team')->first());
        $this->assertSame('notFound', $this->adminSetError($this->adminDestroyTeam($this->admin, 'alice', 'support-team'))['type']);
    }

    public function test_if_in_state_guards_a_set(): void
    {
        $response = $this->adminJmap($this->admin, [['AdminTeam/set', ['accountId' => 'alice', 'ifInState' => 'stale', 'destroy' => ['ops']], 's']])->assertOk();

        $this->assertSame('stateMismatch', $response->json('methodResponses.0.1.type'));
        $this->assertNotNull(Principal::query()->where('uri', 'principals/groups/ops')->first());
    }

    private function forgetAdminRoles(): void
    {
        app(AdminRoleResolver::class)->forget();
    }
}
