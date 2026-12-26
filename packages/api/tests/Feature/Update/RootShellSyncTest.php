<?php

declare(strict_types=1);

namespace Tests\Feature\Update;

use App\Services\Update\RootShellSync;
use App\Support\AppPaths;
use Tests\Support\Update\PreparesUpdateSandbox;
use Tests\Support\WgwDatabaseTestCase;

/**
 * The first request after an update run by an older updater brings the root
 * app shell up to the installed release.
 */
final class RootShellSyncTest extends WgwDatabaseTestCase
{
    use PreparesUpdateSandbox;

    protected function setUp(): void
    {
        parent::setUp();
        $this->bootUpdateSandbox();
        $this->writeTree($this->installRoot, [
            'sw.js' => "// old worker\n",
            'index.html' => "<!-- old shell -->\n",
            'workbox-old11111.js' => "// old workbox\n",
            'packages/apps/shell/dist/sw.js' => "// new worker\n",
            'packages/apps/shell/dist/index.html' => "<!-- new shell -->\n",
            'packages/apps/shell/dist/workbox-new22222.js' => "// new workbox\n",
        ]);
        $this->markInstalled();
    }

    private function markInstalled(): void
    {
        $lock = $this->app->make(AppPaths::class)->lockFile();
        if (! is_dir(dirname($lock))) {
            mkdir(dirname($lock), 0775, true);
        }
        touch($lock);
    }

    protected function tearDown(): void
    {
        $this->destroyUpdateSandbox();
        parent::tearDown();
    }

    public function test_stale_root_shell_is_replaced_once_per_version(): void
    {
        $this->app->make(RootShellSync::class)->syncIfStale();

        $this->assertSame("// new worker\n", file_get_contents($this->installRoot.'/sw.js'));
        $this->assertSame("<!-- new shell -->\n", file_get_contents($this->installRoot.'/index.html'));
        $this->assertSame("// new workbox\n", file_get_contents($this->installRoot.'/workbox-new22222.js'));
        $this->assertFileDoesNotExist($this->installRoot.'/workbox-old11111.js');

        // Marker is current: a later change at the root is left alone until the next version.
        file_put_contents($this->installRoot.'/sw.js', "// hand edit\n");
        $this->app->make(RootShellSync::class)->syncIfStale();
        $this->assertSame("// hand edit\n", file_get_contents($this->installRoot.'/sw.js'));

        file_put_contents($this->installRoot.'/VERSION', "0.1.1\n");
        $this->app->make(RootShellSync::class)->syncIfStale();
        $this->assertSame("// new worker\n", file_get_contents($this->installRoot.'/sw.js'));
    }

    public function test_a_failed_copy_leaves_the_old_worker_and_waits_before_retrying(): void
    {
        // A directory where index.html belongs: the copy cannot replace it.
        unlink($this->installRoot.'/index.html');
        mkdir($this->installRoot.'/index.html');
        file_put_contents($this->installRoot.'/index.html/keep', 'x');

        $this->app->make(RootShellSync::class)->syncIfStale();

        // sw.js comes last, so it still matches the shell browsers get.
        $this->assertSame("// old worker\n", file_get_contents($this->installRoot.'/sw.js'));
        $this->assertFileExists($this->installRoot.'/workbox-old11111.js');

        // Fixed, but within the hour: no new attempt (and no new warning).
        unlink($this->installRoot.'/index.html/keep');
        rmdir($this->installRoot.'/index.html');
        $this->app->make(RootShellSync::class)->syncIfStale();
        $this->assertSame("// old worker\n", file_get_contents($this->installRoot.'/sw.js'));

        $this->travel(61)->minutes();
        $this->app->make(RootShellSync::class)->syncIfStale();
        $this->assertSame("// new worker\n", file_get_contents($this->installRoot.'/sw.js'));
    }

    public function test_a_shell_without_workbox_files_keeps_the_root_ones(): void
    {
        unlink($this->installRoot.'/packages/apps/shell/dist/workbox-new22222.js');

        $this->app->make(RootShellSync::class)->syncIfStale();

        $this->assertSame("// new worker\n", file_get_contents($this->installRoot.'/sw.js'));
        $this->assertFileExists($this->installRoot.'/workbox-old11111.js');
    }

    public function test_nothing_happens_before_the_install(): void
    {
        unlink($this->app->make(AppPaths::class)->lockFile());

        $this->app->make(RootShellSync::class)->syncIfStale();

        $this->assertSame("// old worker\n", file_get_contents($this->installRoot.'/sw.js'));
    }

    public function test_docker_installs_are_left_alone(): void
    {
        config(['wgw.install_channel' => 'docker']);

        $this->app->make(RootShellSync::class)->syncIfStale();

        $this->assertSame("// old worker\n", file_get_contents($this->installRoot.'/sw.js'));
    }

    public function test_an_api_request_runs_the_sync(): void
    {
        $this->getJson('/api/v1/health')->assertOk();

        $this->assertSame("// new worker\n", file_get_contents($this->installRoot.'/sw.js'));
    }
}
