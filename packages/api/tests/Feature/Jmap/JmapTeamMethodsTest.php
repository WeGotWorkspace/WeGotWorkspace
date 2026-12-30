<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Principal;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Settings\GroupDirectoryService;
use App\Services\Teams\TeamRoles;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Teams\TeamsOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Team/changes, the `Team` state and the session capability (#3227). bob is team admin of T1,
 * dave a member of T1 and T2, erin in no Team; alice is organization admin.
 */
final class JmapTeamMethodsTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use AdminTestFixtures;
    use TeamsOverJmap;

    /** @var array<string, string> */
    private array $tokens = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
        $this->seedWgwUser('dave', displayName: 'Dave', email: 'dave@example.org');
        $this->seedWgwUser('erin', displayName: 'Erin', email: 'erin@example.org');
        Principal::query()->firstOrCreate(['uri' => 'principals/groups'], ['displayname' => 'Groups', 'email' => null]);
        $t1 = $this->seedWgwGroup('principals/groups/t1', 'T1');
        $t2 = $this->seedWgwGroup('principals/groups/t2', 'T2');
        $this->addPrincipalToGroup($t1, Principal::forUsername('bob'));
        $this->addPrincipalToGroup($t1, Principal::forUsername('dave'));
        $this->addPrincipalToGroup($t2, Principal::forUsername('dave'));
        app(TeamRoles::class)->appoint('t1', 'bob');
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_the_session_advertises_the_capability_and_its_push_type(): void
    {
        $session = $this->asUser('dave')->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertEquals((object) [], (object) $session->json('capabilities.'.str_replace('.', '\.', JmapCapabilities::TEAMS)));
        $this->assertSame(
            ['maxCandidatesPerQuery' => 20, 'minCandidateTextLength' => 2, 'pushType' => 'Team'],
            $session->json('accounts.dave.accountCapabilities')[JmapCapabilities::TEAMS] ?? null,
        );
    }

    public function test_changes_follow_joining_a_role_a_rename_and_leaving(): void
    {
        $start = $this->state('dave');
        $this->assertSame(['created' => [], 'updated' => [], 'destroyed' => []], $this->changes('dave', $start));
        $this->assertSame(['created' => ['t1', 't2'], 'updated' => [], 'destroyed' => []], $this->changes('dave', '0:'));

        // A role in T1 changes what dave reads of T1 only.
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/dave/isTeamAdmin' => true]));
        $this->assertSame(['created' => [], 'updated' => ['t1'], 'destroyed' => []], $this->changes('dave', $start));

        // A member's new name moves the Teams that show it.
        $afterRole = $this->state('dave');
        Principal::query()->where('uri', 'principals/bob')->update(['displayname' => 'Robert']);
        $this->assertSame(['created' => [], 'updated' => ['t1'], 'destroyed' => []], $this->changes('dave', $afterRole));

        // Joining a new Team, then leaving T2: dave cannot read T2 any more, so its slug is
        // not named from his state; he reads Team/get again.
        $beforeMoves = $this->state('dave');
        $t3 = $this->seedWgwGroup('principals/groups/t3', 'T3');
        $this->addPrincipalToGroup($t3, Principal::forUsername('dave'));
        $this->assertSame(['created' => ['t3'], 'updated' => [], 'destroyed' => []], $this->changes('dave', $beforeMoves));
        app(GroupDirectoryService::class)->setMembership('principals/groups/t2', 'dave', false);
        $this->assertSame('cannotCalculateChanges', $this->changesError('dave', $beforeMoves));

        // The organization admin leaves T3 but still reads it by id, so it is `destroyed`.
        $this->addPrincipalToGroup($t3, Principal::forUsername('alice'));
        $aliceBefore = $this->state('alice');
        app(GroupDirectoryService::class)->setMembership('principals/groups/t3', 'alice', false);
        $this->assertSame(['created' => [], 'updated' => [], 'destroyed' => ['t3']], $this->changes('alice', $aliceBefore));

        // erin's state did not move for any of it: she is in none of these Teams.
        $this->assertSame('0:', $this->state('erin'));
    }

    public function test_a_deleted_team_asks_for_a_fresh_read_and_a_bad_state_is_refused(): void
    {
        $start = $this->state('dave');
        // The organization admin deletes T2 over JMAP (#3230): `AdminTeam/set` destroy.
        $this->assertAdminSetOk($this->adminDestroyTeam($this->tokens['alice'] ??= $this->issueBearerTokenFor('alice'), 'alice', 't2'));
        $this->assertSame('cannotCalculateChanges', $this->changesError('dave', $start));
        $this->assertSame('cannotCalculateChanges', $this->changesError('dave', 'not-a-state'));
        $this->assertSame(['t1'], array_column($this->teamsJmap('dave', [['Team/get', ['ids' => null], 'c0']])->json('methodResponses.0.1.list'), 'id'));
    }

    public function test_a_member_cannot_learn_a_foreign_teams_slug_from_a_made_up_state(): void
    {
        $secret = $this->seedWgwGroup('principals/groups/secret-merger', 'Secret merger');
        $this->addPrincipalToGroup($secret, Principal::forUsername('bob'));
        $id = (int) Principal::query()->where('uri', 'principals/groups/secret-merger')->value('id');

        $response = $this->teamsJmap('erin', [['Team/changes', ['sinceState' => '1:'.$id.':1'], 'c0']]);
        $this->assertSame('cannotCalculateChanges', $response->json('methodResponses.0.1.type'));
        $this->assertStringNotContainsString('secret-merger', (string) $response->getContent());
    }

    public function test_the_push_state_is_the_get_state_and_set_honours_if_in_state(): void
    {
        $state = $this->state('bob');
        $this->assertSame($state, app(JmapPushStateResolver::class)->resolve('bob', ['Team'])['states']['Team']['state'] ?? null);

        $stale = $this->teamsJmap('bob', [['Team/set', ['ifInState' => '1:1:1', 'update' => ['t1' => ['members/erin' => (object) []]]], 'c0']])
            ->json('methodResponses.0');
        $this->assertSame(['error', 'stateMismatch'], [$stale[0], $stale[1]['type']]);

        $set = $this->teamsJmap('bob', [['Team/set', ['ifInState' => $state, 'update' => ['t1' => ['members/erin' => (object) []]]], 'c0']])
            ->json('methodResponses.0.1');
        $this->assertSame($state, $set['oldState']);
        $this->assertNotSame($state, $set['newState']);
        $this->assertSame($set['newState'], $this->state('bob'));
    }

    public function test_an_all_digit_team_slug_reads_changes_and_sets_as_a_string(): void
    {
        $start = $this->state('dave');
        $year = $this->seedWgwGroup('principals/groups/2026', 'Class of 2026');
        $this->addPrincipalToGroup($year, Principal::forUsername('dave'));
        $this->addPrincipalToGroup($year, Principal::forUsername('bob'));
        app(TeamRoles::class)->appoint('2026', 'bob');

        $list = $this->teamsJmap('dave', [['Team/get', ['ids' => null], 'c0']])->json('methodResponses.0.1.list');
        $this->assertSame(['2026', 't1', 't2'], array_column($list, 'id'));
        $this->assertSame(['created' => ['2026'], 'updated' => [], 'destroyed' => []], $this->changes('dave', $start));

        // The Team admin manages it: `mayManageMembers` reads the slug as a string.
        $got = $this->teamsJmap('bob', [['Team/get', ['ids' => ['2026']], 'c0']])->json('methodResponses.0.1.list.0');
        $this->assertSame('2026', $got['id']);
        $this->assertTrue($got['myRights']['mayManageMembers']);
        $this->assertNull($this->updateTeamAs('bob', '2026', ['members/erin' => (object) []]));
        $this->assertSame($this->state('bob'), app(JmapPushStateResolver::class)->resolve('bob', ['Team'])['states']['Team']['state'] ?? null);
    }

    public function test_an_all_digit_username_is_added_appointed_dismissed_and_removed(): void
    {
        $this->seedWgwUser('12345', displayName: 'Digits', email: 'digits@example.org');

        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/12345' => (object) []]));
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/12345/isTeamAdmin' => true]));
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/12345/isTeamAdmin' => false]));
        $this->assertNull($this->updateTeamAs('bob', 't1', ['members/12345' => null]));
    }

    private function state(string $username): string
    {
        return (string) $this->teamsJmap($username, [['Team/get', ['ids' => []], 'c0']])->json('methodResponses.0.1.state');
    }

    /**
     * @return array{created: list<string>, updated: list<string>, destroyed: list<string>}
     */
    private function changes(string $username, string $since): array
    {
        $args = $this->teamsJmap($username, [['Team/changes', ['sinceState' => $since], 'c0']])->json('methodResponses.0.1');
        $this->assertSame($this->state($username), $args['newState']);

        return ['created' => $args['created'], 'updated' => $args['updated'], 'destroyed' => $args['destroyed']];
    }

    private function changesError(string $username, string $since): ?string
    {
        $response = $this->teamsJmap($username, [['Team/changes', ['sinceState' => $since], 'c0']])->json('methodResponses.0');

        return $response[0] === 'error' ? $response[1]['type'] : null;
    }

    private function asUser(string $username): static
    {
        $this->tokens[$username] ??= $this->issueBearerTokenFor($username);

        return $this->withBearer($this->tokens[$username]);
    }
}
