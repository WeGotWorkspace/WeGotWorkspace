<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Storage\WgwStorage;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\WgwDatabaseTestCase;

final class AdminBackupsTest extends WgwDatabaseTestCase
{
    use AdminOverJmap;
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

    public function test_admin_can_list_and_delete_backup(): void
    {
        $backupName = 'test-backup-0.1.0-to-0.1.1.zip';
        app(WgwStorage::class)->data()->makeDirectory('updates/backup');
        $zip = new \ZipArchive;
        $zip->open(app(WgwStorage::class)->data()->path('updates/backup/'.$backupName), \ZipArchive::CREATE);
        $zip->addFromString('database.sqlite', 'fake-backup-bytes');
        $zip->close();

        $token = $this->adminBearerToken();

        $backups = collect($this->adminBackups($token))->keyBy('id');
        $this->assertTrue($backups->has($backupName));
        $this->assertSame($backupName, $backups[$backupName]['name']);

        // The download goes through a ticket for the backup's blob.
        $this->withBearer($token)->postJson('/api/v1/jmap/download-tickets/alice', [
            'blobId' => $backups[$backupName]['blobId'],
            'name' => $backupName,
            'type' => 'application/zip',
        ])->assertSuccessful();

        $this->assertNull($this->destroyAdminBackup($token, $backupName));
        $this->assertNotContains($backupName, array_column($this->adminBackups($token), 'id'));
        $this->assertFalse(app(WgwStorage::class)->data()->exists('updates/backup/'.$backupName));
    }

    public function test_non_admin_cannot_delete_backup(): void
    {
        app(WgwStorage::class)->data()->put('updates/backup/protected.zip', 'bytes');

        $this->assertAdminCapabilityRefused($this->userBearerToken(), 'AdminBackup/set', ['destroy' => ['protected.zip']]);
        $this->assertTrue(app(WgwStorage::class)->data()->exists('updates/backup/protected.zip'));
    }

    public function test_deleting_an_unknown_backup_is_not_found(): void
    {
        $error = $this->destroyAdminBackup($this->adminBearerToken(), 'missing.zip');
        $this->assertSame('notFound', $error['type'] ?? null);
    }
}
