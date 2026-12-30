<?php

declare(strict_types=1);

namespace Tests\Feature\Jmap;

use App\Models\GroupMember;
use App\Models\JmapFileNodeTag;
use App\Models\Principal;
use App\Services\Jmap\JmapCapabilities;
use Illuminate\Support\Facades\DB;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithFileNodeStars;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Stars as the FileNode `isStarred` extension (#3222), in place of the REST `files/star`
 * and `files/starred`: a property, an update and a query filter, all the caller's own.
 */
final class JmapFileNodeStarsTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithFileNodeStars;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    public function test_star_and_unstar_persist_and_the_filter_lists_them(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');

        $this->assertStarSet($token, 'bob', $path, true);
        $this->assertSame([$path], $this->starredPaths($token, 'bob'));
        $this->assertNotNull(
            DB::connection('wgw')->table('drive_starred_items')->where('username', 'bob')->where('path', $path)->first()
        );

        $this->assertStarSet($token, 'bob', $path, false);
        $this->assertSame([], $this->starredPaths($token, 'bob'));
        $this->assertNull(
            DB::connection('wgw')->table('drive_starred_items')->where('username', 'bob')->where('path', $path)->first()
        );
    }

    public function test_get_returns_is_starred_and_a_star_bumps_the_state(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');
        $id = $this->nodeIdAtPath($path);

        $before = $this->starJmap($token, [
            ['FileNode/get', ['accountId' => 'bob', 'ids' => [$id], 'properties' => ['id', 'isStarred']], 'g0'],
        ])->assertOk()->json('methodResponses.0.1');
        $this->assertFalse($before['list'][0]['isStarred']);

        $this->assertStarSet($token, 'bob', $path, true);

        $changes = $this->starJmap($token, [
            ['FileNode/changes', ['accountId' => 'bob', 'sinceState' => $before['state']], 'c0'],
            ['FileNode/get', ['accountId' => 'bob', 'ids' => [$id], 'properties' => ['id', 'isStarred']], 'g0'],
        ])->assertOk()->json('methodResponses');
        $this->assertNotSame($before['state'], $changes[0][1]['newState']);
        $this->assertContains($id, $changes[0][1]['updated']);
        $this->assertTrue($changes[1][1]['list'][0]['isStarred']);
    }

    public function test_the_extension_is_absent_without_its_capability_in_using(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');
        $id = $this->nodeIdAtPath($path);
        $using = [JmapCapabilities::CORE, JmapCapabilities::FILENODE];

        $got = $this->withBearer($token)->postJson('/api/v1/jmap', ['using' => $using, 'methodCalls' => [
            ['FileNode/get', ['accountId' => 'bob', 'ids' => [$id]], 'g0'],
            ['FileNode/set', ['accountId' => 'bob', 'update' => [$id => ['isStarred' => true]]], 's0'],
            ['FileNode/query', ['accountId' => 'bob', 'filter' => ['isStarred' => true]], 'q0'],
        ]])->assertOk()->json('methodResponses');

        $this->assertArrayNotHasKey('isStarred', $got[0][1]['list'][0]);
        $this->assertSame('invalidProperties', $got[1][1]['notUpdated'][$id]['type']);
        $this->assertSame(['error', 'unsupportedFilter'], [$got[2][0], $got[2][1]['type']]);
    }

    public function test_is_starred_must_be_a_boolean(): void
    {
        $token = $this->userBearerToken();
        $id = $this->nodeIdAtPath($this->seedPrivateFile('bob', 'doc.md'));

        $set = $this->starJmap($token, [
            ['FileNode/set', ['accountId' => 'bob', 'update' => [$id => ['isStarred' => 'yes']]], 's0'],
            ['FileNode/query', ['accountId' => 'bob', 'filter' => ['isStarred' => 1]], 'q0'],
        ])->assertOk()->json('methodResponses');

        $this->assertSame('invalidProperties', $set[0][1]['notUpdated'][$id]['type']);
        $this->assertSame(['error', 'invalidArguments'], [$set[1][0], $set[1][1]['type']]);
    }

    public function test_unstar_is_idempotent(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');

        $this->assertStarSet($token, 'bob', $path, false);
        $this->assertSame([], $this->starredPaths($token, 'bob'));
    }

    public function test_a_node_the_caller_cannot_see_cannot_be_starred(): void
    {
        $path = $this->seedPrivateFile('carol', 'secret.md');

        $this->assertStarRefused($this->userBearerToken(), 'bob', $path, true);
        $this->assertSame(0, DB::connection('wgw')->table('drive_starred_items')->where('username', 'bob')->count());
    }

    public function test_a_drive_root_cannot_be_starred(): void
    {
        $token = $this->userBearerToken();
        $this->seedPrivateFile('bob', 'doc.md');

        $this->assertStarRefused($token, 'bob', '/users/bob', true, 'forbidden');
    }

    public function test_a_refused_star_leaves_the_rest_of_the_patch_unwritten(): void
    {
        $token = $this->userBearerToken();
        $this->seedPrivateFile('bob', 'doc.md');
        $root = $this->nodeIdAtPath('/users/bob');

        $set = $this->starJmap($token, [
            ['FileNode/set', ['accountId' => 'bob', 'update' => [$root => ['isStarred' => true, 'tagsAdd' => ['kept-out']]]], 's0'],
        ])->assertOk()->json('methodResponses.0.1');

        $this->assertSame('forbidden', $set['notUpdated'][$root]['type'] ?? null);
        $this->assertSame(0, JmapFileNodeTag::query()->where('node_id', $root)->count());
    }

    public function test_starred_filter_omits_paths_after_group_access_is_lost(): void
    {
        $token = $this->userBearerToken();
        $path = '/groups/team/lost-access.md';
        $this->createDriveFile($token, '/groups/team', 'lost-access.md');

        $this->assertStarSet($token, 'bob', $path, true);
        $this->assertSame([$path], $this->starredPaths($token, 'bob'));

        $bob = Principal::forUsername('bob');
        $team = Principal::query()->where('uri', 'principals/groups/team')->first();
        $this->assertNotNull($bob);
        $this->assertNotNull($team);
        GroupMember::query()->where('principal_id', $team->id)->where('member_id', $bob->id)->delete();

        $this->assertSame([], $this->starredPaths($token, 'bob'));
    }

    public function test_the_starred_filter_combines_with_a_parent(): void
    {
        $token = $this->userBearerToken();
        $starred = $this->seedPrivateFile('bob', 'starred.md');
        $this->seedPrivateFile('bob', 'plain.md');
        $this->assertStarSet($token, 'bob', $starred, true);
        $home = $this->nodeIdAtPath('/users/bob');

        $ids = $this->starJmap($token, [
            ['FileNode/query', ['accountId' => 'bob', 'filter' => ['parentId' => $home, 'isStarred' => false]], 'q0'],
            ['FileNode/query', ['accountId' => 'bob', 'filter' => ['parentId' => $home, 'isStarred' => true]], 'q1'],
        ])->assertOk()->json('methodResponses');

        $this->assertNotContains($this->nodeIdAtPath($starred), $ids[0][1]['ids']);
        $this->assertContains($this->nodeIdAtPath('/users/bob/plain.md'), $ids[0][1]['ids']);
        $this->assertSame([$this->nodeIdAtPath($starred)], $ids[1][1]['ids']);
    }
}
