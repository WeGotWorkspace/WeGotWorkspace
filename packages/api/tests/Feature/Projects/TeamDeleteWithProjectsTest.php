<?php

declare(strict_types=1);

namespace Tests\Feature\Projects;

use App\Dav\Server\WebdavWriteGuardPlugin;
use App\Models\CalendarInstance;
use App\Models\JmapFileNode;
use App\Models\Project;
use App\Models\ProjectMarker;
use App\Models\ProjectResource;
use App\Services\Jmap\FileNodes\FileNodeIndexService;
use App\Services\Jmap\JmapCapabilities;
use App\Storage\WgwStorage;
use Sabre\DAV\Exception\Forbidden;
use Sabre\DAV\Server;
use Sabre\HTTP\Request as SabreRequest;
use Sabre\HTTP\Response as SabreResponse;
use Tests\Support\AdminOverJmap;
use Tests\Support\WgwDatabaseTestCase;

/**
 * #819 B3: Team delete removes every Project of the Team, live or archived, and the
 * Admin state names how many there are, so the confirmation can say so.
 */
final class TeamDeleteWithProjectsTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
    use ProjectsWorld;

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_team_delete_removes_every_project_of_the_team_and_says_how_many(): void
    {
        $this->listProjects('dave')->assertOk(); // the default Project of T1
        $live = $this->createProject('bob', 't1', 'Launch');
        $archived = $this->createProject('bob', 't1', 'Old');
        Project::query()->whereKey($archived['id'])->update(['archived_at' => now()]);
        $other = $this->createProject('carol', 't2', 'Elsewhere');

        $groups = collect($this->asUser('alice')->getJson('/api/v1/admin/state')->assertOk()->json('groups'))->keyBy('name');
        $this->assertSame(3, $groups['t1']['projectCount']);
        $this->assertSame(1, $groups['t2']['projectCount'], 'T2 has its new Project only; its default comes on first read.');

        $this->assertSame(3, $this->adminRecords($this->orgAdminToken(), 'alice', 'AdminTeam')['t1']['projectCount'] ?? null);
        $this->assertAdminSetOk($this->adminDestroyTeam($this->orgAdminToken(), 'alice', 't1'));

        $this->assertSame([$other['id']], Project::query()->pluck('id')->all());
        $this->assertSame(0, ProjectResource::query()->whereIn('project_id', [$live['id'], $archived['id']])->count());
        $this->assertNull(ProjectMarker::query()->find('t1'));
        $this->assertSame(0, CalendarInstance::query()->where('principaluri', 'principals/groups/t1')->count());
        $this->assertFalse(app(WgwStorage::class)->files()->directoryExists('groups/t1/Launch'));
        $this->asUser('carol')->getJson('/api/v1/projects/'.$other['id'])->assertOk();
    }

    public function test_a_team_made_again_with_the_same_slug_starts_without_projects(): void
    {
        $this->createProject('bob', 't1', 'Launch');
        $this->assertAdminSetOk($this->adminDestroyTeam($this->orgAdminToken(), 'alice', 't1'));

        $this->assertAdminSetOk($this->adminCreateTeam($this->orgAdminToken(), 'alice', ['name' => 't1', 'displayName' => 'T1 again']));

        $this->assertSame(['T1 again Project'], Project::query()->where('group_slug', 't1')->pluck('name')->all());
    }

    public function test_a_client_cannot_delete_rename_or_move_the_team_drive_root(): void
    {
        $guard = app(WebdavWriteGuardPlugin::class);
        $move = new SabreRequest('MOVE', '/files/groups/t1');
        $move->setHeader('Destination', '/files/groups/t1-copy');
        foreach ([new SabreRequest('DELETE', '/files/groups/t1'), $move, new SabreRequest('DELETE', '/files/users/bob')] as $request) {
            try {
                $guard->beforeMethod($request, new SabreResponse);
                $this->fail($request->getMethod().' '.$request->getPath().' must be refused.');
            } catch (Forbidden) {
                $this->addToAssertionCount(1);
            }
        }

        app(WgwStorage::class)->files()->makeDirectory('groups/t1');
        app(FileNodeIndexService::class)->ensureRootsIndexed('bob', ['t1']);
        $root = JmapFileNode::query()->where('storage_key', 'groups/t1')->firstOrFail();
        $rights = $this->asUser('bob')->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE],
            'methodCalls' => [['FileNode/get', ['accountId' => 'bob', 'ids' => [$root->node_id]], 'g']],
        ])->assertOk()->json('methodResponses.0.1.list.0.myRights');
        $this->assertIsArray($rights);
        $set = $this->asUser('bob')->postJson('/api/v1/jmap', [
            'using' => [JmapCapabilities::CORE, JmapCapabilities::FILENODE],
            'methodCalls' => [
                ['FileNode/set', ['accountId' => 'bob', 'update' => [$root->node_id => ['name' => 'renamed']]], 'u'],
                ['FileNode/set', ['accountId' => 'bob', 'destroy' => [$root->node_id], 'onDestroyRemoveChildren' => true], 'd'],
            ],
        ])->json('methodResponses');
        $this->assertSame('forbidden', $set[0][1]['notUpdated'][$root->node_id]['type'] ?? null);
        $this->assertSame('forbidden', $set[1][1]['notDestroyed'][$root->node_id]['type'] ?? null);
        $this->assertTrue(app(WgwStorage::class)->files()->directoryExists('groups/t1'));

        // Unbinding the root is how an overwriting MOVE or COPY would delete it.
        try {
            $guard->beforeUnbind('files/groups/t1');
            $this->fail('Unbinding a Drive root must be refused.');
        } catch (Forbidden) {
            $this->addToAssertionCount(1);
        }
        $guard->initialize(new Server([]));
        foreach (['MOVE', 'COPY'] as $method) {
            foreach (['files/groups/t1', 'files/users/bob'] as $root) {
                $overwrite = new SabreRequest($method, '/files/groups/t1/Scratch');
                $overwrite->setHeader('Destination', '/'.$root);
                try {
                    $guard->beforeMethod($overwrite, new SabreResponse);
                    $this->fail($method.' onto '.$root.' must be refused.');
                } catch (Forbidden) {
                    $this->addToAssertionCount(1);
                }
            }
        }
        $this->assertTrue(app(WgwStorage::class)->files()->directoryExists('groups/t1'));
        $this->assertFalse($rights['mayRename']);
        $this->assertFalse($rights['mayDelete']);
    }

    private function orgAdminToken(): string
    {
        return $this->tokens['alice'] ??= $this->issueBearerTokenFor('alice');
    }
}
