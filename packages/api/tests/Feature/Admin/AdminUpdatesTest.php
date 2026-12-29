<?php

declare(strict_types=1);

namespace Tests\Feature\Admin;

use App\Services\Update\UpdateStateStore;
use App\Storage\WgwStorage;
use App\Support\AppVersion;
use App\Support\WgwInstallConfig;
use Illuminate\Support\Facades\File;
use Tests\Support\AdminOverJmap;
use Tests\Support\AdminTestFixtures;
use Tests\Support\Update\FakeHttps;
use Tests\Support\WgwDatabaseTestCase;

final class AdminUpdatesTest extends WgwDatabaseTestCase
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

    public function test_cancel_a_running_update_asks_it_to_stop_and_returns_the_state(): void
    {
        $store = app(UpdateStateStore::class);
        $store->ensureDirs();
        $store->write(['phase' => 'downloading', 'phase_updated_at' => date('c')]);
        file_put_contents($store->absolutePath($store->lockPath()), (string) getmypid());
        // Held like the runner holds it, so the state read does not recover it as stale.
        $lock = fopen($store->absolutePath($store->lockPath()), 'c+');
        $this->assertTrue(is_resource($lock) && flock($lock, LOCK_EX | LOCK_NB));

        try {
            $this->assertNull($this->updateAdminJob($this->adminBearerToken(), 'update', ['cancelRequested' => true]));
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }

        $this->assertStringContainsString('Cancellation requested by admin user.', implode("\n", array_map(
            static fn (mixed $line): string => is_array($line) ? (string) json_encode($line) : (string) $line,
            $store->readLog(),
        )));
    }

    public function test_admin_can_read_update_state(): void
    {
        $job = $this->adminJob($this->adminBearerToken(), 'update');
        foreach (['installChannel', 'installedVersion', 'schemaVersion', 'compatible', 'updateAvailable', 'logLines'] as $key) {
            $this->assertArrayHasKey($key, $job);
        }
        // The backup files are AdminBackup objects.
        $this->assertArrayNotHasKey('backups', $job);
    }

    public function test_update_state_exposes_install_channel_from_env(): void
    {
        config(['wgw.install_channel' => 'docker']);

        $this->assertSame('docker', $this->adminJob($this->adminBearerToken(), 'update')['installChannel']);
    }

    public function test_docker_channel_blocks_web_update_check(): void
    {
        config(['wgw.install_channel' => 'docker']);

        $error = $this->startAdminJob($this->adminBearerToken(), ['kind' => 'update', 'action' => 'check']);
        $this->assertSame('forbidden', $error['type'] ?? null);
        $this->assertSame(403, $error['status'] ?? null);
    }

    public function test_docker_channel_blocks_web_update_apply(): void
    {
        config(['wgw.install_channel' => 'docker']);

        $error = $this->startAdminJob($this->adminBearerToken(), ['kind' => 'update', 'action' => 'apply']);
        $this->assertSame('forbidden', $error['type'] ?? null);
        $this->assertSame(403, $error['status'] ?? null);
    }

    public function test_docker_channel_installed_version_uses_version_file_not_stale_job_state(): void
    {
        $installRoot = storage_path('framework/testing/wgw-docker-version-'.uniqid('', true));
        File::ensureDirectoryExists($installRoot);
        File::put($installRoot.'/VERSION', "0.1.80\n");

        $previousAppRoot = getenv('WGW_APP_ROOT') ?: '';
        putenv('WGW_APP_ROOT='.$installRoot);
        $_ENV['WGW_APP_ROOT'] = $installRoot;
        putenv('WGW_IMAGE=ghcr.io/wegotworkspace/wegotworkspace:0.1.80');
        $_ENV['WGW_IMAGE'] = 'ghcr.io/wegotworkspace/wegotworkspace:0.1.80';
        $this->app->forgetInstance(WgwInstallConfig::class);
        $this->app->forgetInstance(AppVersion::class);

        config(['wgw.install_channel' => 'docker']);

        $recentAt = date('c');
        app(WgwStorage::class)->data()->put(
            'updates/state.json',
            json_encode([
                'phase' => 'extracting',
                'current' => ['from' => '0.1.70', 'to' => '0.1.71', 'at' => $recentAt],
                'phase_progress' => [
                    'completed' => 100,
                    'total' => 200,
                    'percent' => 50,
                    'updatedAt' => $recentAt,
                ],
            ], JSON_UNESCAPED_SLASHES)."\n",
        );

        try {
            $job = $this->adminJob($this->adminBearerToken(), 'update');
            $this->assertSame('docker', $job['installChannel']);
            $this->assertSame('0.1.80', $job['installedVersion']);
            $this->assertSame('0.1.80', $job['imageTag']);
            $this->assertFalse($job['inProgress']);
            $this->assertNull($job['phase']);
        } finally {
            if ($previousAppRoot !== '') {
                putenv('WGW_APP_ROOT='.$previousAppRoot);
                $_ENV['WGW_APP_ROOT'] = $previousAppRoot;
            } else {
                putenv('WGW_APP_ROOT');
                unset($_ENV['WGW_APP_ROOT']);
            }
            putenv('WGW_IMAGE');
            unset($_ENV['WGW_IMAGE']);
            $this->app->forgetInstance(WgwInstallConfig::class);
            $this->app->forgetInstance(AppVersion::class);
            if (File::isDirectory($installRoot)) {
                File::deleteDirectory($installRoot);
            }
        }
    }

    public function test_admin_can_round_trip_update_log(): void
    {
        $token = $this->adminBearerToken();

        app(WgwStorage::class)->data()->put('updates/process.log', "[2026-01-01T00:00:00+00:00] test line\n");

        $log = $this->adminJob($token, 'update', ['id', 'logLines']);
        $this->assertSame('[2026-01-01T00:00:00+00:00] test line', $log['logLines'][0]);

        $this->assertNull($this->updateAdminJob($token, 'update', ['logLines' => []]));
        $this->assertSame([], $this->adminJob($token, 'update', ['id', 'logLines'])['logLines']);
    }

    public function test_invalid_update_job_type_returns_bad_request(): void
    {
        $error = $this->startAdminJob($this->adminBearerToken(), ['kind' => 'update', 'action' => 'unknown']);
        $this->assertSame('invalidProperties', $error['type'] ?? null);
        $this->assertSame(400, $error['status'] ?? null);
        $this->assertSame('action must be check or apply.', $error['description'] ?? null);
    }

    public function test_update_check_job_can_be_triggered(): void
    {
        $feed = 'https://updates.test/manifest.json';
        config(['wgw.update_feed_url' => $feed]);
        FakeHttps::install();
        FakeHttps::$bodies[$feed] = (string) json_encode([
            'version' => '9.9.9',
            'package_url' => 'https://updates.test/pkg.zip',
            'checksum_sha256' => str_repeat('ab', 32),
            'checksum_signature' => 'c2ln',
        ], JSON_UNESCAPED_SLASHES);
        $store = app(UpdateStateStore::class);
        $state = $store->read();
        unset($state['last_check_at']);
        $store->write($state);

        try {
            $token = $this->adminBearerToken();
            $this->assertNull($this->startAdminJob($token, ['kind' => 'update', 'action' => 'check']));
            $job = $this->adminJob($token, 'update');
            $this->assertArrayHasKey('installedVersion', $job);
            $this->assertSame('9.9.9', $job['latest']['version']);
        } finally {
            FakeHttps::remove();
        }
    }

    public function test_non_admin_cannot_trigger_update_job(): void
    {
        $this->assertAdminCapabilityRefused($this->userBearerToken(), 'AdminJob/set', ['create' => ['j' => ['kind' => 'update', 'action' => 'check']]]);
        $this->assertAdminCapabilityRefused($this->userBearerToken(), 'AdminJob/get', ['ids' => ['update']]);
    }
}
