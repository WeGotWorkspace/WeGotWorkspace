<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use App\Http\Controllers\Api\V1\Files\FilesController;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithFileNodeStars;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The deprecated REST star routes (#3222), kept for the `wegot` CLI until it can send the
 * FileNode `isStarred` extension: they still work, say they are deprecated, and a REST
 * star is the same star JMAP reads.
 */
final class FilesStarRestDeprecatedTest extends WgwDatabaseTestCase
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

    public function test_star_unstar_and_starred_work_and_are_marked_deprecated(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');
        $expected = '@'.FilesController::STAR_ROUTES_DEPRECATED_AT;

        $this->withBearer($token)->postJson('/api/v1/files/star?path='.$path)
            ->assertOk()
            ->assertHeader('Deprecation', $expected)
            ->assertJsonPath('starred', true)
            ->assertJsonMissingPath('data');
        $this->withBearer($token)->getJson('/api/v1/files/starred')
            ->assertOk()
            ->assertHeader('Deprecation', $expected)
            ->assertJsonPath('list', [$path])
            ->assertJsonMissingPath('data');

        $this->withBearer($token)->deleteJson('/api/v1/files/star?path='.$path)
            ->assertOk()
            ->assertJsonPath('starred', false);
        $this->withBearer($token)->getJson('/api/v1/files/starred')
            ->assertOk()
            ->assertJsonPath('list', []);
    }

    public function test_a_rest_star_shows_over_jmap_and_moves_the_file_node_state(): void
    {
        $token = $this->userBearerToken();
        $path = $this->seedPrivateFile('bob', 'doc.md');
        $id = $this->nodeIdAtPath($path);
        $before = $this->starJmap($token, [
            ['FileNode/get', ['accountId' => 'bob', 'ids' => [$id], 'properties' => ['id']], 'g0'],
        ])->assertOk()->json('methodResponses.0.1.state');

        $this->withBearer($token)->postJson('/api/v1/files/star?path='.$path)->assertOk();

        $this->assertSame([$path], $this->starredPaths($token, 'bob'));
        $changes = $this->starJmap($token, [
            ['FileNode/changes', ['accountId' => 'bob', 'sinceState' => $before], 'c0'],
        ])->assertOk()->json('methodResponses.0.1');
        $this->assertContains($id, $changes['updated']);
    }

    public function test_a_path_the_caller_cannot_read_is_not_found(): void
    {
        $this->seedPrivateFile('alice', 'secret.md');

        $this->withBearer($this->userBearerToken())
            ->postJson('/api/v1/files/star?path=/users/alice/secret.md')
            ->assertNotFound();
    }
}
