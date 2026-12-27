<?php

declare(strict_types=1);

namespace Tests\Feature\Update;

use App\Services\Update\UpdateStateService;
use Tests\Support\Update\PreparesUpdateSandbox;
use Tests\Support\WgwDatabaseTestCase;

final class UpdateHappyPathTest extends WgwDatabaseTestCase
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

    public function test_full_update_cycle_succeeds(): void
    {
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()));

        $ops = $this->operations();
        $checked = $ops->check();
        $this->assertTrue($checked['updateAvailable']);
        $this->assertSame('0.1.0', $checked['installedVersion']);
        $this->assertSame('0.2.0', $checked['latest']['version']);
        $this->assertSame(self::PACKAGE_URL, $checked['latest']['package_url']);
        $this->assertFalse($checked['inProgress']);

        $this->withBackupDatabase(function (\PDO $pdo) use ($ops): void {
            $this->seedCanary();
            $result = $ops->apply(['version' => '0.2.0']);

            $this->assertTrue($result['ok']);
            $this->assertSame('0.2.0', $result['version']);
            $this->assertSame('Update applied successfully.', $result['message']);
            $this->assertIsString($result['finishedAt']);
            $this->assertHistory($pdo, 'success', 'Update applied successfully.');

            $zips = $this->backupZips();
            $this->assertCount(1, $zips);
            $this->assertBackupTakenBeforeFileSwap($zips[0], $pdo);

            $state = $this->app->make(UpdateStateService::class)->snapshot();
            $this->assertFalse($state['inProgress']);
            $this->assertNull($state['phase']);
            $this->assertSame('0.2.0', $state['installedVersion']);
            $this->assertFalse($state['updateAvailable']);
            $this->assertTrue($state['lastResult']['ok']);
            $this->assertCount(1, $state['backups']);
            $this->assertTrue($state['backups'][0]['downloadable']);
            $this->assertSame('0.1.0', $state['backups'][0]['fromVersion']);
            $this->assertSame('0.2.0', $state['backups'][0]['toVersion']);
        });

        $this->assertSame("0.2.0\n", file_get_contents($this->installRoot.'/VERSION'));
        $this->assertStringContainsString('new-index', (string) file_get_contents($this->installRoot.'/index.php'));
        $this->assertSame("apps-new\n", file_get_contents($this->installRoot.'/packages/apps/marker.txt'));
        $this->assertStringContainsString(
            'LOCAL_MARKER=keep-me',
            (string) file_get_contents($this->installRoot.'/packages/api/.env'),
        );
        $this->assertSame(
            "log-before\n",
            file_get_contents($this->installRoot.'/packages/api/storage/logs/laravel.log'),
        );
        $this->assertUpdaterIdle();

        $log = $this->logText();
        $backupAt = strpos($log, 'Stage: Creating backup.');
        $replaceAt = strpos($log, 'Stage: Replacing files.');
        $this->assertIsInt($backupAt);
        $this->assertIsInt($replaceAt);
        $this->assertLessThan($replaceAt, $backupAt);
        $this->assertStringContainsString('Update finished successfully.', $log);
        $this->assertSame([], $this->envCopies(), 'The .env copy is removed after a successful update.');
    }

    public function test_an_update_keeps_only_the_two_newest_backups(): void
    {
        $oldest = $this->plantBackup('backup-20200101120000-from-0.0.1-to-0.0.2.zip');
        $older = $this->plantBackup('backup-20210101120000-from-0.0.2-to-0.0.3.zip', withLegacyEnv: true);
        $legacyDir = $this->dataRoot.'/updates/backup/backup-20190101120000-from-0.0.0-to-0.0.1';
        mkdir($legacyDir, 0775, true);
        file_put_contents($legacyDir.'/packages-api.env', "APP_KEY=base64:legacy\n");
        $envDir = $this->dataRoot.'/updates/env-backup';
        mkdir($envDir, 0700, true);
        // Kept by an earlier failed update; its backup is pruned now.
        file_put_contents($envDir.'/backup-20200101120000-from-0.0.1-to-0.0.2.env', "APP_KEY=base64:old\n");
        // Newest by file time, oldest by name: the name decides.
        touch($oldest, time() + 60);

        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()));
        $this->operations()->check();
        $this->withBackupDatabase(function (): void {
            $this->assertTrue($this->operations()->apply(['version' => '0.2.0'])['ok']);
        });

        $zips = $this->backupZips();
        $this->assertCount(2, $zips);
        $this->assertSame($older, $zips[0]);
        $this->assertStringContainsString('-from-0.1.0-to-0.2.0.zip', $zips[1]);
        $this->assertDirectoryDoesNotExist($legacyDir);
        foreach ($zips as $zip) {
            $this->assertBackupHoldsNoAppKey($zip);
        }
        $this->assertSame([], $this->envCopies());
        $this->assertStringContainsString('Removed old update backup backup-20200101120000', $this->logText());
    }

    public function test_deleting_a_backup_removes_its_env_copy(): void
    {
        $zip = $this->plantBackup();
        $envDir = $this->dataRoot.'/updates/env-backup';
        mkdir($envDir, 0700, true);
        $copy = $envDir.'/'.basename($zip, '.zip').'.env';
        file_put_contents($copy, "APP_KEY=base64:old\n");

        $this->app->make(UpdateStateService::class)->deleteBackup(basename($zip));

        $this->assertFileDoesNotExist($zip);
        $this->assertFileDoesNotExist($copy);
    }
}
