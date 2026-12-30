<?php

declare(strict_types=1);

namespace Tests\Feature\Drive;

use Illuminate\Support\Facades\DB;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\DriveTestFixtures;
use Tests\Support\InteractsWithFileNodeStars;
use Tests\Support\WgwDatabaseTestCase;

/**
 * A star is per user: someone an item is shared with may star it like their own,
 * without changing the item or what anyone else sees. Over the FileNode `isStarred`
 * extension since #3222.
 */
final class FilesShareeStarTest extends WgwDatabaseTestCase
{
    use DriveTestFixtures;
    use InteractsWithFileNodeStars;

    private const SHARE_ROOT = '/users/bob/workspace';

    private const SHARED_FILE = self::SHARE_ROOT.'/plan.md';

    private string $ownerToken;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpDriveFixtures();
        $this->ownerToken = $this->userBearerToken();
        $this->createDriveDirectory('/users/bob', 'workspace');
        $this->createDriveFile($this->ownerToken, self::SHARE_ROOT, 'plan.md');
        $this->createDriveFile($this->ownerToken, '/users/bob', 'private.md');
        // Users here share with each other; Epic #1915 only lets colleagues share.
        $this->seedSharedTeamForEveryone();
    }

    protected function tearDown(): void
    {
        $this->tearDownDriveFixtures();
        parent::tearDown();
    }

    /**
     * @return iterable<string, array{0: string}>
     */
    public static function accessProvider(): iterable
    {
        yield 'view' => ['view'];
        yield 'edit' => ['edit'];
        yield 'full' => ['full'];
    }

    #[DataProvider('accessProvider')]
    public function test_sharee_can_star_and_unstar_a_shared_folder_and_file(string $access): void
    {
        $this->shareWithCarol($access);
        $carol = $this->carolBearerToken();

        foreach ([self::SHARE_ROOT, self::SHARED_FILE] as $path) {
            $this->assertStarSet($carol, 'carol', $path, true);
        }

        $this->assertEqualsCanonicalizing([self::SHARE_ROOT, self::SHARED_FILE], $this->starredPaths($carol, 'carol'));

        $this->assertStarSet($carol, 'carol', self::SHARED_FILE, false);

        $this->assertSame([self::SHARE_ROOT], $this->starredPaths($carol, 'carol'));
    }

    public function test_a_sharee_star_is_invisible_to_the_owner_and_other_sharees(): void
    {
        $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'member',
            'defaultAccess' => 'view',
            'shareWith' => [
                'carol' => ['access' => 'view'],
                'alice' => ['access' => 'view'],
            ],
        ])->assertCreated();

        $this->assertStarSet($this->carolBearerToken(), 'carol', self::SHARED_FILE, true);

        $this->assertSame([], $this->starredPaths($this->ownerToken, 'bob'));
        $this->assertSame([], $this->starredPaths($this->adminBearerToken(), 'alice'));

        $rows = DB::connection('wgw')->table('drive_starred_items')->pluck('username')->all();
        $this->assertSame(['carol'], $rows);
    }

    public function test_the_owner_unstarring_does_not_change_the_sharee_star(): void
    {
        $this->shareWithCarol('view');
        $carol = $this->carolBearerToken();

        $this->assertStarSet($this->ownerToken, 'bob', self::SHARED_FILE, true);
        $this->assertStarSet($carol, 'carol', self::SHARED_FILE, true);
        $this->assertStarSet($this->ownerToken, 'bob', self::SHARED_FILE, false);

        $this->assertSame([self::SHARED_FILE], $this->starredPaths($carol, 'carol'));
        $this->assertSame([], $this->starredPaths($this->ownerToken, 'bob'));
    }

    public function test_a_caller_without_access_cannot_star_or_unstar(): void
    {
        $carol = $this->carolBearerToken();

        $this->assertStarRefused($carol, 'carol', self::SHARED_FILE, true);
        $this->assertStarRefused($carol, 'carol', self::SHARED_FILE, false);

        $this->shareWithCarol('view');

        $this->assertStarRefused($carol, 'carol', '/users/bob/private.md', true);
        $this->assertStarRefused($carol, 'carol', '/users/bob', true);

        $this->assertSame(0, DB::connection('wgw')->table('drive_starred_items')->count());
    }

    public function test_losing_access_hides_the_star_and_regaining_access_shows_it_again(): void
    {
        $shareId = $this->shareWithCarol('view');
        $carol = $this->carolBearerToken();

        $this->assertStarSet($carol, 'carol', self::SHARED_FILE, true);

        $this->withBearer($this->ownerToken)->shareJmap('DELETE', '/api/v1/files/shares/'.$shareId)->assertOk();

        $this->assertSame([], $this->starredPaths($carol, 'carol'));

        $this->shareWithCarol('view');

        $this->assertSame([self::SHARED_FILE], $this->starredPaths($carol, 'carol'));
    }

    private function shareWithCarol(string $access): string
    {
        $response = $this->withBearer($this->ownerToken)->shareJmap('POST', '/api/v1/files/shares', [
            'path' => self::SHARE_ROOT,
            'kind' => 'member',
            'defaultAccess' => $access,
            'shareWith' => [
                'carol' => ['access' => $access],
            ],
        ])->assertCreated();

        return (string) $response->json('data.id');
    }
}
