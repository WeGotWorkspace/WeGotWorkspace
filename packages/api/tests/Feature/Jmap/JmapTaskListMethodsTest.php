<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\Principal;
use App\Services\Calendars\CalendarCollectionUris;
use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\JmapPushStateResolver;
use App\Services\Tasks\InboxTaskListProvisioner;
use App\Support\WgwSettings;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Support\TasksTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Epic #3170 chunk B: the tasks capability and TaskList/get|changes|set
 * (draft-ietf-jmap-tasks-07) for an owner, a sharee, a Team list and the Inbox.
 * Guests and TaskNotification are in JmapTasksGuestAndNotificationTest.
 */
final class JmapTaskListMethodsTest extends WgwDatabaseTestCase
{
    use TasksTestFixtures;

    private const TEAM = 'team';

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::TASKS];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpTasksFixtures();
        $this->seedInboxTaskListFor('alice');
        $team = $this->seedWgwGroup('principals/groups/'.self::TEAM, 'Team');
        $bob = Principal::forUsername('bob');
        $this->assertNotNull($bob);
        $this->addPrincipalToGroup($team, $bob);
        $this->seedSharedTeam('colleagues', 'alice', 'bob', 'carol');
    }

    public function test_session_advertises_tasks_with_the_07_account_fields(): void
    {
        $session = $this->withBearer($this->userBearerToken())->getJson('/api/v1/jmap/session')->assertOk();

        $this->assertEquals((object) [], (object) $session->json('capabilities.'.$this->key(JmapCapabilities::TASKS)));
        $this->assertSame([
            'maxTaskListsPerTask' => 1,
            'minDateTime' => '1970-01-01T00:00:00Z',
            'maxDateTime' => '2100-01-01T00:00:00Z',
            'maxExpandedQueryDuration' => 'P1Y',
            'mayCreateTaskList' => true,
        ], $session->json('accounts.bob.accountCapabilities.'.$this->key(JmapCapabilities::TASKS)));
        $this->assertSame('bob', $session->json('primaryAccounts.'.$this->key(JmapCapabilities::TASKS)));
    }

    public function test_tasks_disabled_drops_the_capability(): void
    {
        $this->setAppSetting(WgwSettings::TASKS_ENABLED, false);

        $session = $this->withBearer($this->userBearerToken())->getJson('/api/v1/jmap/session')->assertOk();
        $this->assertArrayNotHasKey(JmapCapabilities::TASKS, (array) $session->json('capabilities'));
        $this->jmap('bob', [['TaskList/get', ['accountId' => 'bob'], 'a']])
            ->assertStatus(400)
            ->assertJsonPath('type', 'urn:ietf:params:jmap:error:unknownCapability');
    }

    public function test_get_returns_the_inbox_and_team_list_in_the_07_shape(): void
    {
        $response = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob']);
        $lists = collect($response['list'])->keyBy('id');

        $inbox = $lists[InboxTaskListProvisioner::URI];
        $this->assertTrue($inbox['isDefault']);
        $this->assertTrue($inbox['isVisible']);
        $this->assertTrue($inbox['isSubscribed']);
        $this->assertNull($inbox['timeZone']);
        $this->assertNull($inbox['defaultAlertsWithTime']);
        $this->assertNull($inbox['defaultAlertsWithoutTime']);
        $this->assertSame('inbox', $inbox['wgw:role']);
        $this->assertSame('personal', $inbox['wgw:scope']);
        $this->assertFalse($inbox['wgw:isSharee']);
        $this->assertSame([
            'mayReadItems' => true,
            'mayWrite' => true,
            'mayUpdatePrivate' => true,
            'mayShare' => true,
            'mayDelete' => false,
        ], $inbox['myRights']);
        foreach (['role', 'scope', 'groupSlug', 'projectId', 'isSharee', 'etag'] as $restOnly) {
            $this->assertArrayNotHasKey($restOnly, $inbox);
        }

        $team = $lists[CalendarCollectionUris::groupTaskListApiId(self::TEAM)];
        $this->assertSame('group', $team['wgw:role']);
        $this->assertSame('group', $team['wgw:scope']);
        $this->assertSame(self::TEAM, $team['wgw:groupSlug']);
        $this->assertFalse($team['isDefault']);
        $this->assertTrue($team['myRights']['mayWrite']);
        $this->assertFalse($team['myRights']['mayDelete']);

        $byId = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => [InboxTaskListProvisioner::URI, 'nope'], 'properties' => ['name']]);
        $this->assertSame(['nope'], $byId['notFound']);
        $this->assertSame(['id', 'name'], array_keys($byId['list'][0]));
    }

    public function test_changes_provisions_the_inbox_and_matches_the_get_state(): void
    {
        $changes = $this->call1('bob', 'TaskList/changes', ['accountId' => 'bob', 'sinceState' => '0:']);
        $this->assertContains(InboxTaskListProvisioner::URI, $changes['created']);

        $get = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => []]);
        $this->assertSame($get['state'], $changes['newState']);
    }

    public function test_create_update_destroy_and_changes(): void
    {
        $before = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => []])['state'];

        $set = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'ifInState' => $before,
            'create' => ['n1' => ['name' => 'Errands', 'color' => '#ff0000', 'description' => 'Out and about', 'sortOrder' => 7, 'isVisible' => true]],
        ]);
        $created = $set['created']['n1'];
        $id = $created['id'];
        $this->assertSame('Errands', $created['name']);
        $this->assertSame('#ff0000', $created['color']);
        $this->assertSame('Out and about', $created['description']);
        $this->assertSame(7, $created['sortOrder']);
        $this->assertTrue($created['myRights']['mayDelete']);
        $this->assertSame($before, $set['oldState']);
        $this->assertNotSame($before, $set['newState']);

        $changes = $this->call1('bob', 'TaskList/changes', ['accountId' => 'bob', 'sinceState' => $before]);
        $this->assertSame([$id], $changes['created']);
        $this->assertSame($set['newState'], $changes['newState']);

        $updated = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'update' => [$id => ['name' => 'Chores', 'sortOrder' => 2, 'myRights' => $created['myRights']]],
        ]);
        $this->assertArrayHasKey($id, $updated['updated']);
        $after = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0];
        $this->assertSame('Chores', $after['name']);
        $this->assertSame(2, $after['sortOrder']);

        $stale = $this->call1('bob', 'TaskList/changes', ['accountId' => 'bob', 'sinceState' => $set['newState']]);
        $this->assertSame([$id], $stale['updated']);

        $destroyed = $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'destroy' => [$id]]);
        $this->assertSame([$id], $destroyed['destroyed']);
        $gone = $this->call1('bob', 'TaskList/changes', ['accountId' => 'bob', 'sinceState' => $updated['newState']]);
        $this->assertSame([$id], $gone['destroyed']);
    }

    public function test_if_in_state_mismatch_rejects_the_call(): void
    {
        $this->jmap('bob', [['TaskList/set', ['accountId' => 'bob', 'ifInState' => '1:inbox:999', 'create' => ['n1' => ['name' => 'X']]], 'a']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.0', 'error')
            ->assertJsonPath('methodResponses.0.1.type', 'stateMismatch');
    }

    public function test_changes_with_a_bad_state_cannot_calculate(): void
    {
        $this->jmap('bob', [['TaskList/changes', ['accountId' => 'bob', 'sinceState' => 'garbage'], 'a']])
            ->assertOk()
            ->assertJsonPath('methodResponses.0.1.type', 'cannotCalculateChanges');
    }

    public function test_destroy_with_tasks_needs_on_destroy_remove_tasks(): void
    {
        $id = $this->createList('bob', 'Full');
        $this->seedTaskViaPdo('bob', 'one.ics', $this->sampleTodoIcs('One'), $id);

        $refused = $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'destroy' => [$id]]);
        $this->assertSame('taskListHasTask', $refused['notDestroyed'][$id]['type']);

        $removed = $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'onDestroyRemoveTasks' => true, 'destroy' => [$id]]);
        $this->assertSame([$id], $removed['destroyed']);
    }

    public function test_inbox_and_team_list_cannot_be_destroyed(): void
    {
        $team = CalendarCollectionUris::groupTaskListApiId(self::TEAM);
        $set = $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'destroy' => [InboxTaskListProvisioner::URI, $team]]);

        $this->assertSame('forbidden', $set['notDestroyed'][InboxTaskListProvisioner::URI]['type']);
        $this->assertSame('forbidden', $set['notDestroyed'][$team]['type']);
    }

    public function test_on_success_set_is_default_is_ignored(): void
    {
        $set = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'onSuccessSetIsDefault' => '#n1',
            'create' => ['n1' => ['name' => 'Wants default']],
        ]);
        $id = $set['created']['n1']['id'];

        $lists = collect($this->call1('bob', 'TaskList/get', ['accountId' => 'bob'])['list'])->keyBy('id');
        $this->assertTrue($lists[InboxTaskListProvisioner::URI]['isDefault']);
        $this->assertFalse($lists[$id]['isDefault']);
    }

    public function test_unknown_and_server_set_properties_are_invalid(): void
    {
        $set = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'create' => [
                'a' => ['name' => 'A', 'isDefault' => true],
                'b' => ['name' => 'B', 'colour' => 'red'],
                'c' => ['name' => 'C', 'isVisible' => false],
            ],
            'update' => [InboxTaskListProvisioner::URI => ['wgw:role' => 'work']],
        ]);

        $this->assertSame(['isDefault'], $set['notCreated']['a']['properties']);
        $this->assertSame(['colour'], $set['notCreated']['b']['properties']);
        $this->assertSame(['isVisible'], $set['notCreated']['c']['properties']);
        $this->assertSame('invalidProperties', $set['notUpdated'][InboxTaskListProvisioner::URI]['type']);
        $this->assertSame(['wgw:role'], $set['notUpdated'][InboxTaskListProvisioner::URI]['properties']);
    }

    public function test_team_list_create_via_vendor_group_slug(): void
    {
        $this->appointTeamAdmin(self::TEAM, 'bob');
        $set = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'create' => ['t1' => ['name' => 'Team backlog', 'wgw:groupSlug' => self::TEAM]],
        ]);

        $this->assertArrayHasKey('t1', $set['created'], json_encode($set['notCreated']) ?: '');
        $this->assertSame('group', $set['created']['t1']['wgw:scope']);
        $this->assertSame(self::TEAM, $set['created']['t1']['wgw:groupSlug']);
    }

    public function test_share_with_reaches_the_sharee_with_07_rights(): void
    {
        $id = $this->createList('bob', 'Shared Projects');

        $set = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'update' => [$id => ['shareWith' => ['alice' => ['mayReadItems' => true, 'mayWrite' => false]]]],
        ]);
        $this->assertArrayHasKey($id, $set['updated']);

        $owner = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0];
        $this->assertSame([
            'mayReadItems' => true,
            'mayWrite' => false,
            'mayUpdatePrivate' => false,
            'mayShare' => false,
            'mayDelete' => false,
        ], $owner['shareWith']['alice']);

        $shared = $this->sharedCopy('alice', 'Shared Projects');
        $this->assertTrue($shared['wgw:isSharee']);
        $this->assertNull($shared['shareWith']);
        $this->assertFalse($shared['myRights']['mayWrite']);
        $this->assertFalse($shared['myRights']['mayShare']);
        // A sharee may dismiss their copy.
        $this->assertTrue($shared['myRights']['mayDelete']);

        // The pointer form grants write; the full map replaces (and so revokes).
        $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'update' => [$id => ['shareWith/alice' => ['mayWrite' => true]]]]);
        $this->assertTrue($this->sharedCopy('alice', 'Shared Projects')['myRights']['mayWrite']);
        $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'update' => [$id => ['shareWith' => (object) []]]]);
        $this->assertNull($this->findList('alice', 'Shared Projects'));
    }

    public function test_sharee_changes_only_name_and_color_and_destroy_dismisses(): void
    {
        $id = $this->createList('bob', 'Ours');
        $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'update' => [$id => ['shareWith' => ['alice' => ['mayWrite' => true]]]]]);
        $copy = $this->sharedCopy('alice', 'Ours');

        $refused = $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'update' => [$copy['id'] => ['description' => 'Mine now']]]);
        $this->assertSame('forbidden', $refused['notUpdated'][$copy['id']]['type']);

        $renamed = $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'update' => [$copy['id'] => ['name' => 'Bob stuff']]]);
        $this->assertArrayHasKey($copy['id'], $renamed['updated']);
        $this->assertSame('Ours', $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => [$id]])['list'][0]['name']);

        $dismissed = $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'destroy' => [$copy['id']]]);
        $this->assertSame([$copy['id']], $dismissed['destroyed']);
        $this->assertNull($this->findList('alice', 'Bob stuff'));
        $this->assertSame([], $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => [$id]])['notFound']);
    }

    public function test_create_with_a_refused_share_leaves_no_list_behind(): void
    {
        $before = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => []])['state'];

        $set = $this->call1('bob', 'TaskList/set', [
            'accountId' => 'bob',
            'create' => ['t1' => ['name' => 'Ghost', 'shareWith' => ['nobody' => ['mayWrite' => true]]]],
        ]);

        $this->assertSame('invalidProperties', $set['notCreated']['t1']['type']);
        $this->assertNull($this->findList('bob', 'Ghost'));
        $this->assertSame($before, $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => []])['state']);
    }

    public function test_set_is_subscribed_restores_a_dismissed_share(): void
    {
        $id = $this->createList('bob', 'Back again');
        $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'update' => [$id => ['shareWith' => ['alice' => ['mayWrite' => true]]]]]);
        $copy = $this->sharedCopy('alice', 'Back again');

        $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'update' => [$copy['id'] => ['isSubscribed' => false]]]);
        $this->assertNull($this->findList('alice', 'Back again'));

        $set = $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'update' => [$copy['id'] => ['isSubscribed' => true]]]);
        $this->assertArrayHasKey($copy['id'], $set['updated']);
        $this->assertNotNull($this->findList('alice', 'Back again'));
    }

    public function test_refused_resubscribe_patch_leaves_the_share_dismissed(): void
    {
        $id = $this->createList('bob', 'Stay away');
        $this->call1('bob', 'TaskList/set', ['accountId' => 'bob', 'update' => [$id => ['shareWith' => ['alice' => ['mayWrite' => true]]]]]);
        $copy = $this->sharedCopy('alice', 'Stay away');
        $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'update' => [$copy['id'] => ['isSubscribed' => false]]]);

        $set = $this->call1('alice', 'TaskList/set', ['accountId' => 'alice', 'update' => [$copy['id'] => ['isSubscribed' => true, 'description' => 'x']]]);
        $this->assertArrayHasKey($copy['id'], $set['notUpdated']);
        $this->assertNull($this->findList('alice', 'Stay away'));
    }

    public function test_push_state_equals_the_jmap_and_rest_state(): void
    {
        $this->createList('bob', 'Zeta');
        $this->createList('bob', 'Alpha');
        $jmapState = $this->call1('bob', 'TaskList/get', ['accountId' => 'bob', 'ids' => []])['state'];

        $resolver = app()->make(JmapPushStateResolver::class);
        $states = $resolver->resolve('bob', $resolver->enabledTypes(['Task', 'TaskList'], 'bob'))['states'];
        $this->assertSame($jmapState, $states['TaskList']['state']);
        $this->assertSame($jmapState, $states['Task']['state']);

        $rest = $this->withBearer($this->issueBearerTokenFor('bob'))->getJson('/api/v1/tasks/tasklists/changes')->assertOk();
        $this->assertSame($jmapState, $rest->json('newState'));
    }

    private function createList(string $user, string $name): string
    {
        return (string) $this->call1($user, 'TaskList/set', ['accountId' => $user, 'create' => ['n' => ['name' => $name]]])['created']['n']['id'];
    }

    /**
     * @return array<string, mixed>
     */
    private function sharedCopy(string $user, string $name): array
    {
        $list = $this->findList($user, $name);
        $this->assertIsArray($list, $name);

        return $list;
    }

    /**
     * @return array<string, mixed>|null
     */
    private function findList(string $user, string $name): ?array
    {
        /** @var list<array<string, mixed>> $lists */
        $lists = $this->call1($user, 'TaskList/get', ['accountId' => $user])['list'];
        foreach ($lists as $list) {
            if (($list['name'] ?? null) === $name) {
                return $list;
            }
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function call1(string $user, string $method, array $args): array
    {
        $response = $this->jmap($user, [[$method, $args, 'c0']])->assertOk();
        $this->assertSame($method, $response->json('methodResponses.0.0'), json_encode($response->json('methodResponses.0.1')) ?: '');

        return (array) $response->json('methodResponses.0.1');
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function jmap(string $user, array $calls): TestResponse
    {
        return $this->withBearer($this->issueBearerTokenFor($user))
            ->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $calls]);
    }

    /** A dotted json path key for a URN (its dots escaped). */
    private function key(string $urn): string
    {
        return str_replace('.', '\.', $urn);
    }
}
