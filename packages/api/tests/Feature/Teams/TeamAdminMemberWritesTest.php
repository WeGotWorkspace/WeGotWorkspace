<?php

declare(strict_types=1);

namespace Tests\Feature\Teams;

use App\Models\Principal;
use App\Models\TeamAdmin;
use App\Services\Settings\GroupDirectoryService;
use App\Services\Settings\UserSettingsReader;
use App\Services\Teams\TeamMemberDirectory;
use App\Services\Teams\TeamRoles;
use Illuminate\Testing\TestResponse;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\SettingsOverJmap;
use Tests\Support\Teams\TeamsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #2278: member management by a team admin, and what the role does not reach. Over JMAP since
 * #3227 (`Team/get`, `Team/set`, `TeamCandidate/query|get`), with the same rules as `/teams/*` had.
 *
 * alice is organization admin and in no Team but the old Administrators one. bob is team
 * admin of T1; dave is a plain member of T1; carol is alone in T2; erin is in no Team.
 */
final class TeamAdminMemberWritesTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;
    use SettingsOverJmap;
    use TeamsOverJmap;

    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave', email: 'dave@example.org');
        $this->seedWgwUser('erin', displayName: 'Erin Carolsen', email: 'erin@example.org');

        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $t1 = $this->seedWgwGroup('principals/groups/t1', 'T1');
        $t2 = $this->seedWgwGroup('principals/groups/t2', 'T2');
        $this->addPrincipalToGroup($t1, $this->principal('bob'));
        $this->addPrincipalToGroup($t1, $this->principal('dave'));
        $this->addPrincipalToGroup($t2, $this->principal('carol'));
        app(TeamRoles::class)->appoint('t1', 'bob');
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_candidates_and_member_writes_need_the_role_for_that_team(): void
    {
        $writes = [
            'add member' => ['members/erin' => (object) []],
            'remove member' => ['members/dave' => null],
            'appoint' => ['members/dave/isTeamAdmin' => true],
            'dismiss' => ['members/bob/isTeamAdmin' => false],
        ];

        // dave: plain member of T1. carol: not in T1. bob: team admin of T1, not of T2.
        foreach ([['dave', 't1'], ['carol', 't1'], ['erin', 't1'], ['bob', 't2']] as [$caller, $team]) {
            foreach ($writes as $name => $patch) {
                $refused = $this->updateTeamAs($caller, $team, $patch);
                $unknown = $this->updateTeamAs($caller, 'nope', $patch);
                $this->assertSame('notFound', $refused['type'] ?? null, "{$caller} on {$team}: {$name}");
                $this->assertSame($unknown, $refused, "{$caller} on {$team}: {$name} must answer like an unknown Team.");
            }
            [, $refused] = $this->searchCandidatesAs($caller, $team, 'er');
            [, $unknown] = $this->searchCandidatesAs($caller, 'nope', 'er');
            $this->assertSame(['type' => 'invalidArguments', 'description' => 'Team not found.'], $refused, "{$caller} on {$team}: candidates");
            $this->assertSame($unknown, $refused);
            if ($caller !== 'dave') {
                $this->assertNull($this->teamAs($caller, $team), "{$caller} reads no Team they are not in.");
            }
        }

        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
    }

    public function test_a_plain_member_reads_the_names_of_their_team_and_nothing_more(): void
    {
        $this->assertSame([
            'id' => 't1',
            'name' => 'T1',
            'members' => [
                'bob' => ['displayName' => 'Bob'],
                'dave' => ['displayName' => 'Dave'],
            ],
            'myRights' => ['mayManageMembers' => false],
        ], $this->teamAs('dave', 't1'));

        // Not a member: notFound, like an unknown Team; ids: null lists only their own Teams.
        $this->assertNull($this->teamAs('carol', 't1'));
        $this->assertSame(
            ['t2'],
            array_column($this->teamsJmap('carol', [['Team/get', ['ids' => null], 'c0']])->json('methodResponses.0.1.list'), 'id'),
        );

        // Reading gives no write: a plain member still cannot add, remove or appoint.
        $this->assertSame('notFound', $this->updateTeamAs('dave', 't1', ['members/erin' => (object) []])['type'] ?? null);
        $this->assertSame('notFound', $this->updateTeamAs('dave', 't1', ['members/bob' => null])['type'] ?? null);
        $this->assertSame('notFound', $this->updateTeamAs('dave', 't1', ['members/dave/isTeamAdmin' => true])['type'] ?? null);
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
    }

    public function test_a_team_admin_manages_the_members_of_their_team(): void
    {
        $erinBefore = app(UserSettingsReader::class)->state('erin');
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/erin' => (object) []]));
        $this->assertSame(['bob', 'dave', 'erin'], $this->memberUsernames('t1'));
        // Joining a Team moves the joiner's UserSettings state, so push wakes their tabs (#3221).
        $this->assertNotSame($erinBefore, app(UserSettingsReader::class)->state('erin'));

        $this->assertSame([
            'bob' => ['displayName' => 'Bob', 'email' => (string) $this->principal('bob')->email, 'isTeamAdmin' => true],
            'dave' => ['displayName' => 'Dave', 'email' => 'dave@example.org', 'isTeamAdmin' => false],
            'erin' => ['displayName' => 'Erin Carolsen', 'email' => 'erin@example.org', 'isTeamAdmin' => false],
        ], $this->teamAs('bob', 't1')['members'] ?? null);
        $this->assertSame(['mayManageMembers' => true], $this->teamAs('bob', 't1')['myRights'] ?? null);

        $this->asUser('erin');
        $erinTeams = $this->userSettings($this->tokens['erin'], 'erin')['groups'];
        $this->assertSame(['principals/groups/t1'], array_column($erinTeams, 'id'));
        $this->assertSame([false], array_column($erinTeams, 'isTeamAdmin'));

        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/erin' => null]));
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));

        // One update can add a member as team admin.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/erin' => ['isTeamAdmin' => true]]));
        $this->assertSame(['bob', 'erin'], app(TeamRoles::class)->teamAdminsOf('t1'));
    }

    public function test_a_team_admin_appoints_and_dismisses_team_admins_of_their_team(): void
    {
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave/isTeamAdmin' => true]));
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave/isTeamAdmin' => true]));
        $this->assertSame(['bob', 'dave'], app(TeamRoles::class)->teamAdminsOf('t1'));
        $this->assertSame(
            [true],
            array_column($this->userSettings($this->issueBearerTokenFor('dave'), 'dave')['groups'], 'isTeamAdmin'),
        );

        // dave may now dismiss bob, and bob may dismiss themself.
        $this->assertNull($this->updateTeamAs('dave', 't1', ['members/bob/isTeamAdmin' => false]));
        $this->assertSame(['dave'], app(TeamRoles::class)->teamAdminsOf('t1'));
        // A plain member again: names only.
        $this->assertSame(['displayName' => 'Dave'], $this->teamAs('bob', 't1')['members']['dave'] ?? null);

        // The last team admin stays: neither a dismissal nor removing them as a member empties the role.
        $lastAdmin = ['type' => 'forbidden', 'description' => 'A Team needs at least one team admin. Appoint another first.'];
        $this->assertSame($lastAdmin, $this->updateTeamAs('dave', 't1', ['members/dave/isTeamAdmin' => false]));
        $this->assertSame($lastAdmin, $this->updateTeamAs('dave', 't1', ['members/dave' => null]));
        $this->assertSame(['dave'], app(TeamRoles::class)->teamAdminsOf('t1'));
        $this->assertContains('dave', $this->memberUsernames('t1'));

        // Handing over in one update: appoint the next team admin, then leave.
        $this->assertNull($this->updateTeamAs('dave', 't1', ['members/bob/isTeamAdmin' => true, 'members/dave' => null]));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
        $this->assertSame(['bob'], $this->memberUsernames('t1'));
    }

    public function test_a_team_admin_can_dismiss_or_remove_themself_in_the_same_update_as_other_changes(): void
    {
        // dave and bob are both team admins of T1; erin is added so there is someone else to remove.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave/isTeamAdmin' => true, 'members/erin' => (object) []]));

        // The dismissal would take away dave's right to manage T1, so it is written last: erin's
        // removal still goes through, and both land.
        $this->assertNull($this->updateTeamAs('dave', 't1', ['members/dave/isTeamAdmin' => false, 'members/erin' => null]));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));

        // The same for leaving the Team next to another removal.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave/isTeamAdmin' => true, 'members/erin' => (object) []]));
        $this->assertNull($this->updateTeamAs('dave', 't1', ['members/dave' => null, 'members/erin' => null]));
        $this->assertSame(['bob'], $this->memberUsernames('t1'));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));

        // Dismissing and removing oneself in one update: the removal ends the role too.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave' => ['isTeamAdmin' => true]]));
        $this->assertNull($this->updateTeamAs('dave', 't1', ['members/dave/isTeamAdmin' => false, 'members/dave' => null]));
        $this->assertSame(['bob'], $this->memberUsernames('t1'));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));

        // Leaving together with removing someone else, once a new team admin is in place.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/erin' => ['isTeamAdmin' => true], 'members/dave' => (object) []]));
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/bob' => null, 'members/dave' => null]));
        $this->assertSame(['erin'], $this->memberUsernames('t1'));
        $this->assertSame(['erin'], app(TeamRoles::class)->teamAdminsOf('t1'));
    }

    public function test_an_update_that_fails_while_writing_leaves_the_team_as_it_was(): void
    {
        // The add is written first; the appointment after it fails.
        TeamAdmin::creating(static function (): never {
            throw new \RuntimeException('Storage refused the write.');
        });
        try {
            $refused = $this->updateTeamAs('bob', 't1', ['members/erin' => (object) [], 'members/dave/isTeamAdmin' => true]);
        } finally {
            TeamAdmin::flushEventListeners();
        }

        $this->assertSame('serverFail', $refused['type'] ?? null);
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'), 'The add is rolled back with the failed appointment.');
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
        $this->assertSame(['bob', 'dave'], array_keys($this->teamAs('bob', 't1')['members'] ?? []));
    }

    public function test_only_a_member_can_be_team_admin_and_only_a_real_user_can_be_added(): void
    {
        $refused = [
            ['members/erin/isTeamAdmin' => true],
            ['members/ghost/isTeamAdmin' => true],
            ['members/ghost' => (object) []],
            ['members/groups' => (object) []],
            // A refused part refuses the whole update: erin is not added either.
            ['members/erin' => (object) [], 'members/ghost' => (object) []],
            ['members/dave/isTeamAdmin' => true, 'members/dave' => null],
            ['members/erin' => ['displayName' => 'Someone']],
            ['members/erin' => true],
            ['name' => 'Renamed'],
            ['members' => ['erin' => (object) []]],
        ];
        foreach ($refused as $patch) {
            $error = $this->updateTeamAs('bob', 't1', $patch);
            $this->assertSame('invalidProperties', $error['type'] ?? null, (string) json_encode($patch));
            $this->assertCount(1, $error['properties'] ?? [], (string) json_encode($error));
        }
        $this->assertSame('invalidPatch', $this->teamsJmap('bob', [['Team/set', ['update' => ['t1' => ['members/erin']]], 'c0']])
            ->json('methodResponses.0.1.notUpdated.t1.type'));

        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
    }

    public function test_teams_are_neither_created_nor_deleted_here(): void
    {
        $set = $this->teamsJmap('alice', [['Team/set', ['create' => ['n' => ['name' => 'New']], 'destroy' => ['t1']], 'c0']])->json('methodResponses.0.1');
        $this->assertSame('forbidden', $set['notCreated']['n']['type'] ?? null);
        $this->assertSame('forbidden', $set['notDestroyed']['t1']['type'] ?? null);
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));
    }

    public function test_the_role_goes_with_the_membership(): void
    {
        $roles = app(TeamRoles::class);
        $roles->appoint('t1', 'dave');

        // Removed through Team/set.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave' => null]));
        $this->assertSame(['bob'], $roles->teamAdminsOf('t1'));

        // Added back: a member again, not a team admin again.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave' => (object) []]));
        $this->assertFalse($roles->isTeamAdmin('dave', 't1'));

        // Removed by the organization admin's member list.
        $this->assertAdminSetOk($this->adminUpdateTeam($this->tokenFor('alice'), 'alice', 't1', ['memberIds' => ['dave' => true]]));
        $this->assertSame([], $roles->teamAdminsOf('t1'));
        $this->assertFalse(TeamAdmin::query()->where('username', 'bob')->exists());
    }

    public function test_a_stale_row_gives_no_role_without_membership(): void
    {
        TeamAdmin::query()->create(['group_slug' => 't2', 'username' => 'bob']);

        $roles = app(TeamRoles::class);
        $this->assertFalse($roles->isTeamAdmin('bob', 't2'));
        $this->assertFalse($roles->mayManageMembers('bob', 't2'));
        $this->assertFalse($roles->mayManageProjects('bob', 't2'));
        $this->assertFalse($roles->mayManageTeamCollections('bob', 't2'));
        $this->assertNull($this->teamAs('bob', 't2'));
    }

    public function test_deleting_a_user_or_a_team_removes_their_rows(): void
    {
        app(TeamRoles::class)->appoint('t1', 'dave');

        $this->assertAdminSetOk($this->adminDestroyUser($this->tokenFor('alice'), 'alice', 'dave'));
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));

        $this->assertAdminSetOk($this->adminDestroyTeam($this->tokenFor('alice'), 'alice', 't1'));
        $this->assertSame(0, TeamAdmin::query()->count());
    }

    public function test_an_organization_admin_manages_any_team_but_gets_no_project_or_collection_role(): void
    {
        $this->assertSame(['carol'], array_keys($this->teamAs('alice', 't2')['members'] ?? []));
        // By id only: the account's Teams are the ones alice is in.
        $this->assertNotContains('t2', array_column($this->teamsJmap('alice', [['Team/get', ['ids' => null], 'c0']])->json('methodResponses.0.1.list'), 'id'));
        $this->assertNull($this->updateTeamAs('alice', 't2', ['members/carol/isTeamAdmin' => true]));
        $this->assertNull($this->updateTeamAs('alice', 't2', ['members/erin' => (object) []]));
        [, , $rows] = $this->searchCandidatesAs('alice', 't2', 'dave');
        $this->assertSame('dave', $rows['list'][0]['id'] ?? null);

        $roles = app(TeamRoles::class);
        $this->assertSame(['carol'], $roles->teamAdminsOf('t2'));
        $this->assertTrue($roles->mayManageMembers('alice', 't2'));
        $this->assertFalse($roles->mayManageProjects('alice', 't2'));
        $this->assertFalse($roles->mayManageTeamCollections('alice', 't2'));
    }

    public function test_organization_admin_team_writes_are_unchanged(): void
    {
        $alice = $this->tokenFor('alice');
        $this->assertAdminSetOk($this->adminSetTeamMember($alice, 'alice', 't1', 'erin', true));
        $this->assertSame(['bob', 'dave', 'erin'], $this->memberUsernames('t1'));
        $this->assertAdminSetOk($this->adminSetTeamMember($alice, 'alice', 't1', 'erin', false));
        $this->assertAdminSetOk($this->adminUpdateTeam($alice, 'alice', 't1', ['displayName' => 'Team One']));
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));
        // A rename or a member add leaves the team admins alone.
        $this->assertSame(['bob'], app(TeamRoles::class)->teamAdminsOf('t1'));
        $this->assertSame('Team One', $this->teamAs('dave', 't1')['name'] ?? null);

        $groups = collect($this->asUser('alice')->getJson('/api/v1/admin/state')->assertOk()->json('groups'))->keyBy('name');
        $this->assertSame(['bob'], $groups['t1']['teamAdmins']);
        $this->assertSame([], $groups['t2']['teamAdmins']);

        // The admin capability stays closed to a team admin.
        $this->adminJmap($this->tokenFor('bob'), [['AdminTeam/set', ['accountId' => 'bob', 'update' => ['t1' => ['memberIds/erin' => true]]], 'c']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
        $this->assertSame(['bob', 'dave'], $this->memberUsernames('t1'));
    }

    public function test_candidates_match_name_username_and_email_and_flag_members(): void
    {
        $find = function (string $text): array {
            [$name, , $rows] = $this->searchCandidatesAs('bob', 't1', $text);
            $this->assertSame('TeamCandidate/query', $name);

            return array_column($rows['list'] ?? [], 'isMember', 'username');
        };

        // "carol" is carol's username and part of erin's display name.
        $this->assertSame(['carol' => false, 'erin' => false], $find('CAROL'));
        $this->assertSame(['dave' => true], $find('dave@example'));
        $this->assertSame([], $find('t1'));
        $this->assertSame([], $find('%%'));

        [, , $rows] = $this->searchCandidatesAs('bob', 't1', 'er');
        $this->assertSame(['id', 'username', 'displayName', 'email', 'isMember'], array_keys($rows['list'][0]));
    }

    public function test_candidates_need_two_characters_and_are_paged_and_rate_limited(): void
    {
        [$name, $error] = $this->searchCandidatesAs('bob', 't1', 'e');
        $this->assertSame(['error', 'invalidArguments'], [$name, $error['type']]);
        $this->assertSame('invalidArguments', $this->teamsJmap('bob', [['TeamCandidate/query', ['filter' => ['teamId' => 't1']], 'q']])
            ->json('methodResponses.0.1.type'));

        for ($i = 0; $i < TeamMemberDirectory::CANDIDATE_LIMIT + 5; $i++) {
            $this->seedWgwUser('zz-user-'.$i, displayName: 'Zed '.$i);
        }
        [, $page] = $this->searchCandidatesAs('bob', 't1', 'zz-user');
        $this->assertCount(TeamMemberDirectory::CANDIDATE_LIMIT, $page['ids']);
        $this->assertSame(TeamMemberDirectory::CANDIDATE_LIMIT + 5, $page['total']);
        $this->assertSame(TeamMemberDirectory::CANDIDATE_LIMIT, $page['limit']);
        $next = $this->teamsJmap('bob', [['TeamCandidate/query', ['filter' => ['teamId' => 't1', 'text' => 'zz-user'], 'position' => 20, 'limit' => 100], 'q']])
            ->json('methodResponses.0.1');
        $this->assertCount(5, $next['ids']);
        $this->assertSame([], array_intersect($page['ids'], $next['ids']));

        // The three searches above each used one of the budget (a refused Team would not have);
        // the query without text was refused before the Team was even looked at.
        for ($i = 3; $i < TeamMemberDirectory::CANDIDATE_REQUESTS_PER_MINUTE; $i++) {
            $this->assertSame('TeamCandidate/query', $this->searchCandidatesAs('bob', 't1', 'zz')[0]);
        }
        [$name, $error] = $this->searchCandidatesAs('bob', 't1', 'zz');
        $this->assertSame(['error', 'serverUnavailable'], [$name, $error['type']]);
        $this->assertGreaterThan(0, $error['retryAfter']);
    }

    /**
     * @return list<string>
     */
    private function memberUsernames(string $slug): array
    {
        $uris = app(GroupDirectoryService::class)->memberPrincipalUris('principals/groups/'.$slug);
        $usernames = array_map(static fn (string $uri): string => basename($uri), $uris);
        sort($usernames);

        return $usernames;
    }

    private function asUser(string $username): static
    {
        return $this->withBearer($this->tokenFor($username));
    }

    private function tokenFor(string $username): string
    {
        return $this->tokens[$username] ??= $this->issueBearerTokenFor($username);
    }

    private function principal(string $username): Principal
    {
        $principal = Principal::forUsername($username);
        $this->assertNotNull($principal);

        return $principal;
    }
}
