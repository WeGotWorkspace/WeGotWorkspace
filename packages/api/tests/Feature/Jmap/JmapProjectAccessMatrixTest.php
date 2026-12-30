<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\GuestIdentity;
use App\Models\Project;
use App\Models\ProjectCollaborator;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\HttpFoundation\Response;
use Tests\Feature\Projects\ProjectsWorld;
use Tests\Support\GuestTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Who may do what with a Project over JMAP (#3226): the checks of the removed REST routes, one row
 * per method and actor. bob is team admin of T1, dave a plain member of it, carol team admin of
 * T2, alice organization admin in no Team, erin in no Team. gina is an invited guest who
 * collaborates on the Project; olga is a guest who does not.
 *
 * Reads: a member of the Project's Team, and for the Project and its people also its collaborator.
 * Writes: a team admin of the Project's Team. Anyone else meets `notFound`, as for an unknown id,
 * and an invited guest is refused every write and the collaborator list (`forbidden`).
 */
final class JmapProjectAccessMatrixTest extends WgwDatabaseTestCase
{
    use GuestTestFixtures;
    use ProjectsWorld;

    private const USING = [JmapCapabilities::CORE, JmapCapabilities::PROJECTS];

    private const READERS = ['bob', 'dave', 'gina'];

    private const TEAM_MEMBERS = ['bob', 'dave'];

    /** @var array<string, mixed> */
    private array $project;

    private GuestIdentity $gina;

    private GuestIdentity $olga;

    /** @var array<string, string> */
    private array $bearer = [];

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
        $this->gina = $this->seedGuest('gina@outside.example', 'Gina');
        $this->olga = $this->seedGuest('olga@outside.example', 'Olga');
        $this->project = $this->createProject('bob', 't1', 'Launch');
        $this->asUser('bob')->projects()->addCollaborator($this->project['id'], ['username' => $this->gina->username])->assertCreated();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    /** @return array<string, array{string}> */
    public static function actors(): array
    {
        return array_combine(
            ['bob', 'dave', 'carol', 'alice', 'erin', 'gina', 'olga'],
            array_map(static fn (string $actor): array => [$actor], ['bob', 'dave', 'carol', 'alice', 'erin', 'gina', 'olga']),
        );
    }

    #[DataProvider('actors')]
    public function test_project_get_and_query_list_only_what_the_actor_may_read(string $actor): void
    {
        $get = $this->jmap($actor, 'Project/get', ['ids' => [$this->project['id']]]);
        $query = $this->jmap($actor, 'Project/query', ['filter' => ['archived' => false]]);

        if (in_array($actor, self::READERS, true)) {
            $this->assertSame([$this->project['id']], array_column($get['list'], 'id'));
            $this->assertContains($this->project['id'], $query['ids']);
            $this->assertSame($actor === 'bob', $get['list'][0]['mayManage']);
        } else {
            $this->assertSame([$this->project['id']], $get['notFound'], $actor.' must not see the Project.');
            $this->assertNotContains($this->project['id'], $query['ids']);
        }
    }

    #[DataProvider('actors')]
    public function test_project_set_writes_only_for_a_team_admin_of_the_team(string $actor): void
    {
        $set = $this->jmap($actor, 'Project/set', ['update' => [$this->project['id'] => ['name' => 'Taken over by '.$actor]]]);
        $name = (string) Project::query()->whereKey($this->project['id'])->value('name');

        if ($actor === 'bob') {
            $this->assertArrayHasKey($this->project['id'], $set['updated']);
            $this->assertSame('Taken over by bob', $name);

            return;
        }
        $this->assertSame('Launch', $name, $actor.' must not rename the Project.');
        $this->assertSame($this->expectedRefusal($actor), $set['notUpdated'][$this->project['id']]['type']);
    }

    #[DataProvider('actors')]
    public function test_project_create_needs_the_team_admin_role(string $actor): void
    {
        $set = $this->jmap($actor, 'Project/set', ['create' => ['p' => ['teamSlug' => 't1', 'name' => 'Mine']]]);

        if ($actor === 'bob') {
            $this->assertSame('t1', $set['created']['p']['teamSlug']);

            return;
        }
        $this->assertSame($this->expectedRefusal($actor), $set['notCreated']['p']['type']);
        $this->assertSame(0, Project::query()->where('name', 'Mine')->count());
    }

    #[DataProvider('actors')]
    public function test_archive_and_purge_need_the_team_admin_role(string $actor): void
    {
        $archive = $this->jmap($actor, 'Project/set', ['update' => [$this->project['id'] => ['archived' => true]]]);
        if ($actor === 'bob') {
            $this->assertTrue($archive['updated'][$this->project['id']]['archived']);
            $this->assertNotNull(Project::query()->whereKey($this->project['id'])->value('archived_at'));

            return;
        }
        $this->assertSame($this->expectedRefusal($actor), $archive['notUpdated'][$this->project['id']]['type']);

        $this->asUser('bob')->projects()->archive($this->project['id'])->assertOk();
        $purge = $this->jmap($actor, 'Project/set', ['destroy' => [$this->project['id']]]);
        $this->assertSame($this->expectedRefusal($actor), $purge['notDestroyed'][$this->project['id']]['type']);
        $this->assertTrue(Project::query()->whereKey($this->project['id'])->exists(), $actor.' must not purge the Project.');
    }

    #[DataProvider('actors')]
    public function test_collaborators_are_listed_to_team_members_and_changed_by_team_admins(string $actor): void
    {
        $collaboratorId = 'c'.ProjectCollaborator::query()->value('id');
        $isGuest = in_array($actor, ['gina', 'olga'], true);

        $get = $this->send($actor, [['ProjectCollaborator/get', ['ids' => [$collaboratorId]], 'g']])->json('methodResponses.0');
        $query = $this->send($actor, [['ProjectCollaborator/query', ['filter' => ['projectId' => $this->project['id']]], 'q']])->json('methodResponses.0');
        if ($isGuest) {
            $this->assertSame(['error', 'forbidden'], [$get[0], $get[1]['type']]);
            $this->assertSame(['error', 'forbidden'], [$query[0], $query[1]['type']]);
        } elseif (in_array($actor, self::TEAM_MEMBERS, true)) {
            $this->assertSame([$collaboratorId], array_column($get[1]['list'], 'id'));
            $this->assertSame([$collaboratorId], $query[1]['ids']);
            // The address a guest was invited at is for the team admins who manage the list.
            $this->assertSame($actor === 'bob' ? 'gina@outside.example' : null, $get[1]['list'][0]['email']);
        } else {
            $this->assertSame([$collaboratorId], $get[1]['notFound']);
            $this->assertSame([], $query[1]['ids']);
        }

        $add = $this->jmap($actor, 'ProjectCollaborator/set', ['create' => ['n' => ['projectId' => $this->project['id'], 'username' => $this->olga->username]]]);
        $remove = $this->jmap($actor, 'ProjectCollaborator/set', ['destroy' => [$collaboratorId]]);
        if ($actor === 'bob') {
            $this->assertSame($this->olga->username, $add['created']['n']['username']);
            $this->assertSame([$collaboratorId], $remove['destroyed']);

            return;
        }
        $this->assertSame($this->expectedRefusal($actor), $add['notCreated']['n']['type']);
        $this->assertSame($this->expectedRefusal($actor), $remove['notDestroyed'][$collaboratorId]['type']);
        $this->assertSame([$this->gina->username], ProjectCollaborator::query()->pluck('username')->all());
    }

    #[DataProvider('actors')]
    public function test_project_people_are_read_by_members_and_collaborators(string $actor): void
    {
        $people = $this->jmap($actor, 'ProjectPerson/get', ['projectId' => $this->project['id'], 'ids' => null]);
        $usernames = array_column($people['list'], 'id');

        if (in_array($actor, self::READERS, true)) {
            $this->assertEqualsCanonicalizing(['bob', 'dave', $this->gina->username], $usernames);
        } else {
            $this->assertSame([], $usernames, $actor.' must not read the Project\'s people.');
        }
    }

    #[DataProvider('actors')]
    public function test_changes_report_only_what_the_actor_may_read(string $actor): void
    {
        $since = (string) $this->jmap($actor, 'Project/get', ['ids' => []])['state'];
        $this->asUser('bob')->projects()->patch($this->project['id'], ['name' => 'Big launch'])->assertOk();

        $changes = $this->jmap($actor, 'Project/changes', ['sinceState' => $since]);
        if (in_array($actor, self::READERS, true)) {
            $this->assertContains($this->project['id'], $changes['updated']);
        } else {
            $this->assertNotContains($this->project['id'], [...$changes['created'], ...$changes['updated'], ...$changes['destroyed']]);
            $this->assertSame($since, $changes['newState'], $actor.'\'s state must not move on another Team\'s write.');
        }
    }

    public function test_another_account_id_is_refused_before_any_lookup(): void
    {
        $response = $this->send('carol', [['Project/get', ['accountId' => 'bob', 'ids' => null], 'g']]);

        $this->assertSame('error', $response->json('methodResponses.0.0'));
        $this->assertSame('accountNotFound', $response->json('methodResponses.0.1.type'));
    }

    /** What a refused write answers: a stranger to the Team meets an unknown id, a guest a refusal. */
    private function expectedRefusal(string $actor): string
    {
        return in_array($actor, ['dave', 'gina', 'olga'], true) ? 'forbidden' : 'notFound';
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
        $account = $this->accountOf($actor);
        $this->bearer[$actor] ??= match ($actor) {
            'gina' => $this->guestBearerToken($this->gina),
            'olga' => $this->guestBearerToken($this->olga),
            default => $this->issueBearerTokenFor($actor),
        };
        $calls = array_map(static fn (array $call): array => [$call[0], ['accountId' => $account, ...$call[1]], $call[2]], $calls);

        return $this->withBearer($this->bearer[$actor])->postJson('/api/v1/jmap', ['using' => self::USING, 'methodCalls' => $calls])->assertOk();
    }

    private function accountOf(string $actor): string
    {
        return match ($actor) {
            'gina' => (string) $this->gina->username,
            'olga' => (string) $this->olga->username,
            default => $actor,
        };
    }
}
