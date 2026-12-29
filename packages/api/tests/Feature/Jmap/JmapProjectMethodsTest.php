<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Services\Jmap\JmapCapabilities;
use App\Services\Jmap\Push\JmapPushStateResolver;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HttpFoundation\Response;
use Tests\Feature\Projects\ProjectsWorld;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The protocol of urn:wgw:jmap:projects (#3226): one state for Project and ProjectCollaborator
 * that the push doorbell also rings with, /changes over it, /query paging (#3134) and /set.
 * Who may do what is JmapProjectAccessMatrixTest.
 */
final class JmapProjectMethodsTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;
    use ProjectsWorld;

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::PROJECTS];

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_the_session_advertises_projects_for_members_and_guests(): void
    {
        $this->asUser('dave')->getJson('/api/v1/jmap/session')->assertOk()
            ->assertJsonPath('capabilities.'.str_replace('.', '\\.', JmapCapabilities::PROJECTS), [])
            ->assertJsonPath('primaryAccounts.'.str_replace('.', '\\.', JmapCapabilities::PROJECTS), 'dave');

        $guest = $this->seedGuest();
        $this->withBearer($this->guestBearerToken($guest))->getJson('/api/v1/jmap/session')->assertOk()
            ->assertJsonPath('primaryAccounts.'.str_replace('.', '\\.', JmapCapabilities::PROJECTS), $guest->username);
    }

    public function test_get_names_the_push_state_and_provisions_the_default_project(): void
    {
        $get = $this->jmap('dave', 'Project/get', ['ids' => null]);

        $this->assertSame([true], array_column($get['list'], 'isDefault'), 'The Team\'s default Project is made on the first read.');
        $push = app(JmapPushStateResolver::class)->resolve('dave', ['Project', 'ProjectCollaborator'])['states'];
        $this->assertSame($get['state'], $push['Project']['state']);
        $this->assertSame($get['state'], $push['ProjectCollaborator']['state']);
    }

    public function test_changes_follow_create_rename_archive_and_purge(): void
    {
        $state = $this->jmap('dave', 'Project/get', ['ids' => []])['state'];

        $project = $this->createProject('bob', 't1', 'Launch');
        $created = $this->jmap('dave', 'Project/changes', ['sinceState' => $state]);
        $this->assertSame([$project['id']], $created['created']);
        $this->assertFalse($created['hasMoreChanges']);

        $this->asUser('bob')->projects()->patch($project['id'], ['name' => 'Big launch'])->assertOk();
        $renamed = $this->jmap('dave', 'Project/changes', ['sinceState' => $created['newState']]);
        $this->assertSame([], $renamed['created']);
        $this->assertContains($project['id'], $renamed['updated']);

        $this->asUser('bob')->projects()->archive($project['id'])->assertOk();
        $this->asUser('bob')->projects()->purge($project['id'])->assertNoContent();
        $purged = $this->jmap('dave', 'Project/changes', ['sinceState' => $renamed['newState']]);
        $this->assertSame([$project['id']], $purged['destroyed']);
        $this->assertSame($purged['newState'], $this->jmap('dave', 'Project/get', ['ids' => []])['state']);
    }

    public function test_an_unchanged_state_answers_no_changes(): void
    {
        $this->createProject('bob', 't1', 'Launch');
        $state = $this->jmap('dave', 'Project/get', ['ids' => []])['state'];

        $changes = $this->jmap('dave', 'Project/changes', ['sinceState' => $state]);

        $this->assertSame([[], [], []], [$changes['created'], $changes['updated'], $changes['destroyed']]);
        $this->assertSame($state, $changes['newState']);
    }

    public function test_a_malformed_state_cannot_calculate_changes(): void
    {
        $error = $this->send('dave', [['Project/changes', ['sinceState' => 'not-a-state'], 'c']])->json('methodResponses.0');

        $this->assertSame(['error', 'cannotCalculateChanges'], [$error[0], $error[1]['type']]);
    }

    public function test_collaborator_changes_share_the_state_and_report_their_own_type(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');
        $guest = $this->seedGuest();
        $state = $this->jmap('dave', 'Project/get', ['ids' => []])['state'];

        $added = $this->jmap('bob', 'ProjectCollaborator/set', ['create' => ['n' => ['projectId' => $project['id'], 'username' => $guest->username]]]);
        $collaborator = $added['created']['n'];
        $this->assertMatchesRegularExpression('/^c[0-9]+$/', $collaborator['id']);
        $this->assertSame($project['id'], $collaborator['projectId']);
        $this->assertFalse($collaborator['invitationMailed']);

        $collaborators = $this->jmap('dave', 'ProjectCollaborator/changes', ['sinceState' => $state]);
        $this->assertSame([$collaborator['id']], $collaborators['created']);
        $projects = $this->jmap('dave', 'Project/changes', ['sinceState' => $state]);
        $this->assertSame([], $projects['created']);
        $this->assertContains($project['id'], $projects['updated'], 'hasCollaborators moved.');
        $this->assertSame($collaborators['newState'], $projects['newState']);

        $this->jmap('bob', 'ProjectCollaborator/set', ['destroy' => [$collaborator['id']]]);
        $removed = $this->jmap('dave', 'ProjectCollaborator/changes', ['sinceState' => $collaborators['newState']]);
        $this->assertSame([$collaborator['id']], $removed['destroyed']);
    }

    public function test_query_pages_with_position_limit_and_total_and_filters_archived(): void
    {
        $alpha = $this->createProject('bob', 't1', 'Alpha');
        $beta = $this->createProject('bob', 't1', 'Beta');
        $gamma = $this->createProject('bob', 't1', 'Gamma');
        $this->asUser('bob')->projects()->archive($gamma['id'])->assertOk();

        $first = $this->jmap('dave', 'Project/query', ['filter' => ['archived' => false], 'position' => 0, 'limit' => 2]);
        $second = $this->jmap('dave', 'Project/query', ['filter' => ['archived' => false], 'position' => 2, 'limit' => 2]);
        $this->assertSame(3, $first['total'], 'The default Project, Alpha and Beta.');
        $this->assertCount(2, $first['ids']);
        $this->assertSame([$beta['id']], $second['ids']);
        $this->assertSame($alpha['id'], $first['ids'][1]);
        $this->assertFalse($first['canCalculateChanges']);
        $this->assertSame($this->jmap('dave', 'Project/get', ['ids' => []])['state'], $first['queryState']);

        $archived = $this->jmap('dave', 'Project/query', ['filter' => ['archived' => true]]);
        $this->assertSame([$gamma['id']], $archived['ids']);
        $this->assertSame(4, $this->jmap('dave', 'Project/query', [])['total']);
        $this->assertSame(0, $this->jmap('dave', 'Project/query', ['filter' => ['teamSlug' => 't2']])['total']);
    }

    public function test_query_changes_cannot_be_calculated(): void
    {
        foreach (['Project/queryChanges', 'ProjectCollaborator/queryChanges'] as $method) {
            $response = $this->send('dave', [[$method, ['sinceQueryState' => 'x'], 'q']])->json('methodResponses.0.1.type');
            $this->assertSame('cannotCalculateChanges', $response);
        }
    }

    public function test_query_refuses_a_sort_and_an_unknown_filter(): void
    {
        $sort = $this->send('dave', [['Project/query', ['sort' => [['property' => 'name']]], 'q']])->json('methodResponses.0.1.type');
        $filter = $this->send('dave', [['Project/query', ['filter' => ['name' => 'x']], 'q']])->json('methodResponses.0.1.type');

        $this->assertSame(['unsupportedSort', 'unsupportedFilter'], [$sort, $filter]);
    }

    public function test_set_refuses_server_set_properties_and_keeps_the_rest_of_the_batch(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');

        $set = $this->jmap('bob', 'Project/set', [
            'create' => ['bad' => ['teamSlug' => 't1', 'name' => 'X', 'isDefault' => true], 'good' => ['teamSlug' => 't1', 'name' => 'Good']],
            'update' => [$project['id'] => ['slug' => 'mine']],
        ]);

        $this->assertSame(['invalidProperties', ['isDefault']], [$set['notCreated']['bad']['type'], $set['notCreated']['bad']['properties']]);
        $this->assertSame('Good', $set['created']['good']['name']);
        $this->assertSame(['slug'], $set['notUpdated'][$project['id']]['properties']);
    }

    public function test_set_keeps_the_rest_reason_in_wgw_reason(): void
    {
        $default = collect($this->jmap('bob', 'Project/get', ['ids' => null])['list'])->firstWhere('isDefault', true);
        $project = $this->createProject('bob', 't1', 'Launch');

        $set = $this->jmap('bob', 'Project/set', [
            'update' => [$default['id'] => ['archived' => true]],
            'destroy' => [$project['id']],
        ]);

        $this->assertSame(['forbidden', 'default_project'], [$set['notUpdated'][$default['id']]['type'], $set['notUpdated'][$default['id']]['wgw:reason']]);
        $this->assertSame(['forbidden', 'not_archived'], [$set['notDestroyed'][$project['id']]['type'], $set['notDestroyed'][$project['id']]['wgw:reason']]);
    }

    public function test_one_patch_unarchives_and_renames(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->projects()->archive($project['id'])->assertOk();

        $set = $this->jmap('bob', 'Project/set', ['update' => [$project['id'] => ['archived' => false, 'name' => 'Relaunch']]]);

        $this->assertSame([false, 'Relaunch'], [$set['updated'][$project['id']]['archived'], $set['updated'][$project['id']]['name']]);
    }

    public function test_if_in_state_refuses_a_stale_write_before_any_change(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');
        $stale = $this->jmap('bob', 'Project/get', ['ids' => []])['state'];
        $this->asUser('bob')->projects()->patch($project['id'], ['name' => 'Big launch'])->assertOk();

        $error = $this->send('bob', [['Project/set', ['ifInState' => $stale, 'update' => [$project['id'] => ['name' => 'Late']]], 's']])->json('methodResponses.0');

        $this->assertSame(['error', 'stateMismatch'], [$error[0], $error[1]['type']]);
        $this->asUser('bob')->projects()->show($project['id'])->assertJsonPath('name', 'Big launch');
    }

    public function test_project_person_get_needs_a_project_and_names_people_by_username(): void
    {
        $project = $this->createProject('bob', 't1', 'Launch');

        $missing = $this->send('dave', [['ProjectPerson/get', ['ids' => null], 'p']])->json('methodResponses.0');
        $this->assertSame(['error', 'invalidArguments'], [$missing[0], $missing[1]['type']]);

        $people = $this->jmap('dave', 'ProjectPerson/get', ['projectId' => $project['id'], 'ids' => ['bob', 'nobody']]);
        $this->assertSame(['bob'], array_column($people['list'], 'id'));
        $this->assertSame('local', $people['list'][0]['origin']);
        $this->assertSame(['nobody'], $people['notFound']);
    }

    /**
     * @param  array<string, mixed>  $args
     * @return array<string, mixed>
     */
    private function jmap(string $actor, string $method, array $args): array
    {
        [$name, $answer] = $this->send($actor, [[$method, $args, 'c']])->json('methodResponses.0');
        $this->assertSame($method, $name, json_encode($answer) ?: '');

        return $answer;
    }

    /**
     * @param  list<array{0: string, 1: array<string, mixed>, 2: string}>  $calls
     * @return TestResponse<Response>
     */
    private function send(string $actor, array $calls): TestResponse
    {
        $calls = array_map(static fn (array $call): array => [$call[0], ['accountId' => $actor, ...$call[1]], $call[2]], $calls);

        return $this->asUser($actor)->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $calls])->assertOk();
    }
}
