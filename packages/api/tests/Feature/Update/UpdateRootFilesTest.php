<?php

declare(strict_types=1);

namespace Tests\Feature\Update;

use Tests\Support\Update\PreparesUpdateSandbox;
use Tests\Support\WgwDatabaseTestCase;

/**
 * Root files Apache serves without PHP (the PWA shell) and the PHP floor a
 * release declares.
 */
final class UpdateRootFilesTest extends WgwDatabaseTestCase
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

    public function test_update_replaces_the_service_worker_and_shell_at_the_root(): void
    {
        $this->writeTree($this->installRoot, [
            'sw.js' => "// old worker\n",
            'index.html' => "<!-- old shell -->\n",
            'workbox-old11111.js' => "// old workbox\n",
            'packages/.htaccess' => "# old deny\n",
            '.htaccess' => "# custom RewriteBase /sub/\n",
        ]);
        $tree = $this->releaseTree() + [
            'sw.js' => "// new worker\n",
            'index.html' => "<!-- new shell -->\n",
            'workbox-new22222.js' => "// new workbox\n",
            'packages/.htaccess' => "Require all denied\n",
            '.htaccess' => "# shipped htaccess\n",
        ];
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($tree));

        $ops = $this->operations();
        $ops->check();
        $this->withBackupDatabase(function () use ($ops): void {
            $this->assertTrue($ops->apply(['version' => '0.2.0'])['ok']);
        });

        $this->assertSame("// new worker\n", file_get_contents($this->installRoot.'/sw.js'));
        $this->assertSame("<!-- new shell -->\n", file_get_contents($this->installRoot.'/index.html'));
        $this->assertSame("// new workbox\n", file_get_contents($this->installRoot.'/workbox-new22222.js'));
        $this->assertFileDoesNotExist($this->installRoot.'/workbox-old11111.js');
        $this->assertSame("Require all denied\n", file_get_contents($this->installRoot.'/packages/.htaccess'));
        // The root .htaccess can carry a custom RewriteBase; the update keeps it.
        $this->assertStringContainsString('# custom RewriteBase /sub/', (string) file_get_contents($this->installRoot.'/.htaccess'));
        $this->assertStringNotContainsString('# shipped htaccess', (string) file_get_contents($this->installRoot.'/.htaccess'));
    }

    public function test_a_release_without_root_pwa_files_leaves_the_installed_ones(): void
    {
        $this->writeTree($this->installRoot, ['sw.js' => "// old worker\n"]);
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()));

        $ops = $this->operations();
        $ops->check();
        $this->withBackupDatabase(function () use ($ops): void {
            $this->assertTrue($ops->apply(['version' => '0.2.0'])['ok']);
        });

        $this->assertSame("// old worker\n", file_get_contents($this->installRoot.'/sw.js'));
    }

    public function test_update_refuses_a_release_that_needs_newer_php(): void
    {
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()), manifestExtra: ['min_php' => '99.0.0']);

        $ops = $this->operations();
        $ops->check();

        try {
            $ops->apply(['version' => '0.2.0']);
            $this->fail('apply() should refuse a release that needs PHP 99.');
        } catch (\InvalidArgumentException $e) {
            $this->assertStringContainsString('needs PHP 99.0.0', $e->getMessage());
        }
        $this->assertSame("0.1.0\n", file_get_contents($this->installRoot.'/VERSION'));
        $this->assertStringContainsString('old-index', (string) file_get_contents($this->installRoot.'/index.php'));
    }

    public function test_update_accepts_a_release_whose_php_floor_this_host_meets(): void
    {
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()), manifestExtra: ['min_php' => '8.3.0']);

        $ops = $this->operations();
        $ops->check();
        $this->withBackupDatabase(function () use ($ops): void {
            $this->assertTrue($ops->apply(['version' => '0.2.0'])['ok']);
        });
    }

    public function test_env_that_cannot_be_put_aside_stops_before_any_file_changes(): void
    {
        $env = $this->installRoot.'/packages/api/.env';
        chmod($env, 0000);
        if (is_readable($env)) {
            chmod($env, 0644);
            $this->markTestSkipped('Running as root: an unreadable file cannot be simulated.');
        }
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()));

        $ops = $this->operations();
        $ops->check();
        try {
            $this->withBackupDatabase(function () use ($ops): void {
                $ops->apply(['version' => '0.2.0']);
            });
            $this->fail('apply() should stop when .env cannot be put aside.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('packages/api/.env', $e->getMessage());
        } finally {
            chmod($env, 0644);
        }

        $this->assertStringContainsString('old-index', (string) file_get_contents($this->installRoot.'/index.php'));
        $this->assertSame("0.1.0\n", file_get_contents($this->installRoot.'/VERSION'));
        $this->assertSame("apps-old\n", file_get_contents($this->installRoot.'/packages/apps/marker.txt'));
        $this->assertStringContainsString('LOCAL_MARKER=keep-me', (string) file_get_contents($env));
    }

    public function test_state_marks_a_release_that_needs_newer_php_incompatible(): void
    {
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()), manifestExtra: ['min_php' => '99.0.0']);

        $state = $this->operations()->check();

        $this->assertFalse($state['compatible']);
        $this->assertContains('PHP for the new release', array_column($state['checks'], 'label'));
    }

    public function test_state_adds_no_row_when_the_host_meets_the_release_php(): void
    {
        $fixture = $this->releaseFixture;
        $this->assertNotNull($fixture);
        $this->publishRelease('0.2.0', $fixture->zip($this->releaseTree()), manifestExtra: ['min_php' => '8.3.0']);

        $state = $this->operations()->check();

        $this->assertNotContains('PHP for the new release', array_column($state['checks'], 'label'));
    }
}
