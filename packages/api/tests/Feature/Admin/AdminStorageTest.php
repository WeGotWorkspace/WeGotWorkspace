<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Models\JmapFileNode;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminStorageTest extends WgwDatabaseTestCase
{
    use AdminTestFixtures;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpAdminFixtures();
    }

    protected function tearDown(): void
    {
        $this->tearDownAdminFixtures();
        parent::tearDown();
    }

    public function test_storage_sums_the_file_index_by_kind(): void
    {
        $this->node('a', 'Holiday.JPG', 1000);
        $this->node('b', 'clip.mp4', 5000);
        $this->node('c', 'report.pdf', 200);
        $this->node('d', 'budget.xlsx', 30);
        $this->node('e', 'archive.zip', 4);
        $this->node('f', 'Folder', null, isDir: true);
        $this->node('g', 'gone.jpg', 999, deleted: true);

        $response = $this->withBearer($this->adminBearerToken())
            ->getJson('/api/v1/admin/storage')
            ->assertOk()
            ->assertJsonPath('usedBytes', 6234)
            ->assertJsonPath('fileCount', 5);

        $byKind = collect($response->json('kinds'))->keyBy('kind');
        $this->assertSame(['fileCount' => 1, 'bytes' => 1000], [
            'fileCount' => $byKind['images']['fileCount'], 'bytes' => $byKind['images']['bytes'],
        ]);
        $this->assertSame(5000, $byKind['video']['bytes']);
        $this->assertSame(200, $byKind['documents']['bytes']);
        $this->assertSame(30, $byKind['spreadsheets']['bytes']);
        $this->assertSame(4, $byKind['other']['bytes']);
        $this->assertSame(1, $byKind['other']['fileCount']);
    }

    public function test_storage_is_for_admins_only(): void
    {
        $this->withBearer($this->userBearerToken())
            ->getJson('/api/v1/admin/storage')
            ->assertForbidden();
    }

    private function node(string $id, string $name, ?int $size, bool $isDir = false, bool $deleted = false): void
    {
        JmapFileNode::query()->create([
            'node_id' => 'fn-'.$id,
            'storage_key' => 'users/alice/'.$name,
            'name' => $name,
            'is_dir' => $isDir,
            'size_bytes' => $size,
            'hash_pending' => false,
            'created_seq' => 1,
            'change_seq' => 1,
            'deleted_at' => $deleted ? now() : null,
        ]);
    }
}
