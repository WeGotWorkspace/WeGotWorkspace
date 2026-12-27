<?php

declare(strict_types=1);

namespace Tests\Feature\Update;

use App\Services\Update\UpdateStateService;
use App\Services\Update\UpdateStateStore;
use Tests\Support\Update\PreparesUpdateSandbox;
use Tests\Support\WgwDatabaseTestCase;

final class UpdateStateTest extends WgwDatabaseTestCase
{
    use PreparesUpdateSandbox;

    protected function setUp(): void
    {
        parent::setUp();
        $this->bootUpdateSandbox();
    }

    protected function tearDown(): void
    {
        $this->destroyUpdateSandbox();
        parent::tearDown();
    }

    public function test_state_tracking_survives_process_restart(): void
    {
        $store = app(UpdateStateStore::class);
        $store->write([
            'latest' => $this->latestMetadata(),
            'phase' => 'extracting',
            'current' => ['from' => '0.1.0', 'to' => '0.2.0', 'at' => date('c')],
            'phase_progress' => [
                'completed' => 1,
                'total' => 4,
                'percent' => 25,
                'updatedAt' => date('c'),
            ],
            'last_result' => ['ok' => false, 'message' => 'still running'],
        ]);
        $planted = $this->plantBackup();

        $reread = app(UpdateStateStore::class);
        $this->assertNotSame($store, $reread);
        $this->assertSame('0.2.0', $reread->read()['latest']['version']);

        file_put_contents($store->absolutePath($store->lockPath()), 'crashed');
        $this->app->forgetInstance(UpdateStateService::class);

        $snapshot = app(UpdateStateService::class)->snapshot();
        $this->assertFalse($snapshot['inProgress']);
        $this->assertNull($snapshot['phase']);
        $this->assertSame('0.2.0', $snapshot['latest']['version']);
        $this->assertSame('still running', $snapshot['lastResult']['message']);
        $this->assertFileDoesNotExist($store->absolutePath($store->lockPath()));
        $this->assertSame(basename($planted), $snapshot['backups'][0]['name']);
    }

    public function test_stale_progress_without_a_lock_is_cleared_and_recent_progress_remains(): void
    {
        $store = app(UpdateStateStore::class);
        $store->write([
            'phase' => 'downloading',
            'current' => ['from' => '0.1.0', 'to' => '0.2.0', 'at' => date('c')],
            'download' => [
                'downloadedBytes' => 1,
                'totalBytes' => 10,
                'percent' => 10,
                'updatedAt' => date('c'),
            ],
            'latest' => $this->latestMetadata(),
        ]);

        $fresh = app(UpdateStateService::class)->snapshot();
        $this->assertTrue($fresh['inProgress']);
        $this->assertSame('downloading', $fresh['phase']);
        $this->assertSame('0.2.0', $fresh['latest']['version']);

        $old = date('c', time() - 600);
        $store->write([
            'phase' => 'downloading',
            'current' => ['from' => '0.1.0', 'to' => '0.2.0', 'at' => $old],
            'download' => [
                'downloadedBytes' => 1,
                'totalBytes' => 10,
                'percent' => 10,
                'updatedAt' => $old,
            ],
            'latest' => $this->latestMetadata(),
        ]);

        $stale = app(UpdateStateService::class)->snapshot();
        $this->assertFalse($stale['inProgress']);
        $this->assertNull($stale['phase']);
        $this->assertSame('0.2.0', $stale['latest']['version']);
    }

    public function test_delete_backup_removes_archive(): void
    {
        $planted = $this->plantBackup();
        $snapshot = app(UpdateStateService::class)->deleteBackup(basename($planted));

        $this->assertFileDoesNotExist($planted);
        $this->assertSame([], $snapshot['backups']);
    }

    public function test_a_downloaded_legacy_backup_holds_no_env(): void
    {
        $planted = $this->plantBackup(withLegacyEnv: true);

        $path = app(UpdateStateService::class)->backupAbsolutePath(basename($planted));

        $zip = new \ZipArchive;
        $this->assertTrue($zip->open($path) === true);
        $this->assertFalse($zip->locateName('packages-api.env'));
        $zip->close();
        $this->assertStringNotContainsString('APP_KEY', (string) file_get_contents($path));
    }

    public function test_a_backup_that_is_not_a_readable_zip_is_not_served(): void
    {
        $dir = $this->dataRoot.'/updates/backup';
        if (! is_dir($dir)) {
            mkdir($dir, 0775, true);
        }
        file_put_contents($dir.'/backup-20200101120000-from-0.0.1-to-0.0.2.zip', "APP_KEY=base64:planted\n");

        $this->expectException(\RuntimeException::class);
        $this->expectExceptionMessage('is not served');
        app(UpdateStateService::class)->backupAbsolutePath('backup-20200101120000-from-0.0.1-to-0.0.2.zip');
    }

    public function test_a_legacy_backup_whose_env_cannot_be_removed_is_not_served(): void
    {
        $this->skipWhenRootIgnoresModeBits();
        $planted = $this->plantBackup(withLegacyEnv: true);
        $dir = dirname($planted);
        chmod($dir, 0555);
        try {
            app(UpdateStateService::class)->backupAbsolutePath(basename($planted));
            $this->fail('Expected the download to be refused.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('is not served', $e->getMessage());
        } finally {
            chmod($dir, 0775);
        }
    }

    /**
     * @return array<string, string>
     */
    private function latestMetadata(): array
    {
        return [
            'version' => '0.2.0',
            'package_url' => self::PACKAGE_URL,
            'checksum_sha256' => str_repeat('ab', 32),
            'checksum_signature' => base64_encode('sig'),
        ];
    }
}
