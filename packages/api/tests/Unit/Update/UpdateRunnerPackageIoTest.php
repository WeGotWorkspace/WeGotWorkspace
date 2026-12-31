<?php

declare(strict_types=1);

namespace Tests\Unit\Update;

use App\Services\Installer\ApiRuntimeEnvService;
use App\Services\Update\UpdateRunner;
use App\Services\Update\UpdateRunnerFilesystem;
use App\Services\Update\UpdateRunnerPackageIo;
use App\Services\Update\UpdateStateStore;
use App\Storage\WgwStorage;
use App\Support\WgwInstallConfig;
use Tests\Support\Update\FakeHttps;
use Tests\Support\Update\TempTree;
use Tests\Support\Update\UpdateReleaseFixture;
use Tests\Support\WgwTestDisks;
use Tests\TestCase;

final class UpdateRunnerPackageIoTest extends TestCase
{
    private string $scratch = '';

    private ?UpdateReleaseFixture $fixture = null;

    protected function setUp(): void
    {
        parent::setUp();
        $this->scratch = sys_get_temp_dir().'/wgw-pkg-'.uniqid('', true);
        mkdir($this->scratch.'/data', 0775, true);
        $this->fixture = UpdateReleaseFixture::generate($this->scratch.'/keys');
        WgwTestDisks::refresh($this->scratch.'/data');
        $this->bindPublicKey($this->fixture->publicKeyPath);
        FakeHttps::install();
        foreach ([WgwStorage::class, UpdateStateStore::class, UpdateRunner::class, UpdateRunnerPackageIo::class] as $abstract) {
            $this->app->forgetInstance($abstract);
        }
    }

    protected function tearDown(): void
    {
        FakeHttps::remove();
        if ($this->scratch !== '' && is_dir($this->scratch)) {
            TempTree::remove($this->scratch);
        }
        parent::tearDown();
    }

    public function test_checksum_and_signature_round_trip(): void
    {
        $io = $this->packages();
        $path = $this->scratch.'/payload.bin';
        file_put_contents($path, 'release-bytes');
        $checksum = hash('sha256', 'release-bytes');
        $io->verifyChecksum($path, strtoupper($checksum));
        $this->assertNotNull($this->fixture);
        $io->verifyChecksumSignature($checksum, $this->fixture->sign($checksum));

        try {
            $io->verifyChecksum($path, str_repeat('0', 64));
            $this->fail('Expected a checksum mismatch to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Release checksum verification failed.', $e->getMessage());
        }
    }

    public function test_signature_rejects_missing_key_invalid_encoding_and_bad_signature(): void
    {
        $missing = $this->packagesWithKey($this->scratch.'/missing.pem');
        try {
            $missing->verifyChecksumSignature('abc', base64_encode('x'));
            $this->fail('Expected a missing public key to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Missing update public key for signature verification.', $e->getMessage());
        }

        $io = $this->packagesWithKey($this->fixture?->publicKeyPath);
        try {
            $io->verifyChecksumSignature('abc', '@@@');
            $this->fail('Expected an invalid signature encoding to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Invalid update signature format.', $e->getMessage());
        }

        try {
            $io->verifyChecksumSignature(str_repeat('ab', 32), base64_encode('not-the-signature'));
            $this->fail('Expected a bad signature to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Release signature verification failed.', $e->getMessage());
        }
    }

    public function test_default_public_key_path_is_the_packaged_key(): void
    {
        $io = new UpdateRunnerPackageIo(
            app(UpdateStateStore::class),
            app(WgwInstallConfig::class),
            app(ApiRuntimeEnvService::class),
            app(UpdateRunnerFilesystem::class),
        );
        try {
            $io->verifyChecksumSignature('abc', base64_encode('not-the-signature'));
            $this->fail('Expected the packaged key to reject a bad signature.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Release signature verification failed.', $e->getMessage());
        }
    }

    public function test_extracts_release_and_rejects_corrupt_or_empty_archives(): void
    {
        $io = $this->packages();
        $this->assertNotNull($this->fixture);
        $bytes = $this->fixture->zip([
            'VERSION' => "0.2.0\n",
            'packages/apps/marker.txt' => "apps-new\n",
        ]);
        $zipPath = $this->scratch.'/release.zip';
        file_put_contents($zipPath, $bytes);
        $staging = $this->scratch.'/staging';
        $io->extractPackage($zipPath, $staging, '0.1.0', '0.2.0');
        $root = $io->resolveReleaseRoot($staging);
        $this->assertSame($staging.'/release', $root);
        $this->assertSame("0.2.0\n", file_get_contents($root.'/VERSION'));

        try {
            $io->extractPackage($this->scratch.'/missing.zip', $this->scratch.'/nope', '0.1.0', '0.2.0');
            $this->fail('Expected a missing archive to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Could not open release ZIP.', $e->getMessage());
        }

        $empty = $this->scratch.'/empty.zip';
        file_put_contents($empty, "PK\x05\x06".str_repeat("\x00", 18));
        try {
            $io->extractPackage($empty, $this->scratch.'/empty-out', '0.1.0', '0.2.0');
            $this->fail('Expected an empty archive to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Release ZIP is empty.', $e->getMessage());
        }
    }

    public function test_download_writes_package_and_drops_empty_or_unreachable_payloads(): void
    {
        $io = $this->packages();
        FakeHttps::$bodies['https://updates.test/pkg.zip'] = 'zip-bytes';
        $target = $this->scratch.'/data/updates/tmp/release.zip';
        if (! is_dir(dirname($target))) {
            mkdir(dirname($target), 0775, true);
        }
        $io->downloadPackage('https://updates.test/pkg.zip', $target, '0.1.0', '0.2.0');
        $this->assertSame('zip-bytes', file_get_contents($target));
        $state = app(UpdateStateStore::class)->read();
        $this->assertSame('downloading', $state['phase']);
        $this->assertSame(9, $state['download']['downloadedBytes']);

        FakeHttps::$bodies['https://updates.test/empty.zip'] = '';
        $emptyTarget = $this->scratch.'/empty.zip';
        try {
            $io->downloadPackage('https://updates.test/empty.zip', $emptyTarget, '0.1.0', '0.2.0');
            $this->fail('Expected an empty download to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Could not download release package.', $e->getMessage());
        }
        $this->assertFileDoesNotExist($emptyTarget);
        $this->assertFileDoesNotExist($emptyTarget.'.part');

        try {
            $io->downloadPackage('https://updates.test/missing.zip', $this->scratch.'/missing.zip', '0.1.0', '0.2.0');
            $this->fail('Expected an unreachable download to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Could not download release package.', $e->getMessage());
        }
        $this->assertFileDoesNotExist($this->scratch.'/missing.zip');

        $partialUrl = 'https://updates.test/partial.zip';
        FakeHttps::$bodies[$partialUrl] = 'short';
        FakeHttps::$headers[$partialUrl] = [
            'HTTP/1.1 200 OK',
            'Content-Length: 100',
        ];
        $partial = $this->scratch.'/partial.zip';
        try {
            $io->downloadPackage($partialUrl, $partial, '0.1.0', '0.2.0');
            $this->fail('Expected an incomplete download to fail.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Downloaded package is incomplete.', $e->getMessage());
        }
        $this->assertFileDoesNotExist($partial);
        $this->assertFileDoesNotExist($partial.'.part');
        $progress = app(UpdateStateStore::class)->read();
        $this->assertSame(100, $progress['download']['totalBytes']);

        app(UpdateStateStore::class)->requestCancel();
        try {
            $io->downloadPackage('https://updates.test/pkg.zip', $this->scratch.'/cancelled.zip', '0.1.0', '0.2.0');
            $this->fail('Expected a cancel request to stop the download.');
        } catch (\RuntimeException $e) {
            $this->assertSame('Update cancelled by user.', $e->getMessage());
        }
    }

    public function test_apply_paths_leaves_an_empty_app_url_unchanged(): void
    {
        $_SERVER['HTTP_HOST'] = 'attacker.example';
        $_SERVER['HTTP_X_FORWARDED_PROTO'] = 'https';
        $_SERVER['HTTPS'] = '';

        $source = $this->scratch.'/source';
        $target = $this->scratch.'/target';
        $env = "APP_KEY=base64:YWJjYWJjYWJjYWJjYWJjYWJjYWJjYWJjYWJjYWJjYWI=\nAPP_URL=\n";
        foreach ([$source, $target] as $root) {
            mkdir($root.'/packages/api/vendor', 0775, true);
            touch($root.'/packages/api/vendor/autoload.php');
            file_put_contents($root.'/packages/api/.env', $env);
        }

        try {
            $this->packages()->applyPaths($source, $target, ['packages/api']);
            $written = (string) file_get_contents($target.'/packages/api/.env');
            $this->assertStringNotContainsString('attacker.example', $written);
            $this->assertMatchesRegularExpression('/^APP_URL=$/m', $written);
        } finally {
            unset($_SERVER['HTTP_HOST'], $_SERVER['HTTP_X_FORWARDED_PROTO'], $_SERVER['HTTPS']);
        }
    }

    public function test_apply_paths_swaps_files_and_directories_without_leftovers(): void
    {
        $source = $this->scratch.'/source';
        $target = $this->scratch.'/target';
        $this->writeTree($source, ['index.php' => 'new-index', 'packages/apps/marker.txt' => 'apps-new']);
        $this->writeTree($target, [
            'index.php' => 'old-index',
            'packages/apps/marker.txt' => 'apps-old',
            'packages/apps/dropped.txt' => 'gone in the release',
        ]);

        $this->packages()->applyPaths($source, $target, ['index.php', 'packages/apps']);

        $this->assertSame('new-index', file_get_contents($target.'/index.php'));
        $this->assertSame('apps-new', file_get_contents($target.'/packages/apps/marker.txt'));
        $this->assertFileDoesNotExist($target.'/packages/apps/dropped.txt');
        $this->assertSame([], $this->swapLeftovers($target));
    }

    /**
     * The outage this guards against: the old updater deleted index.php and
     * then copied the new one, and a request killed in between left the site
     * without index.php. A copy that fails now leaves the live path alone.
     */
    public function test_a_failed_copy_leaves_the_installed_path_serving(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            $this->markTestSkipped('chmod cannot deny reads to the root user.');
        }
        $source = $this->scratch.'/source';
        $target = $this->scratch.'/target';
        $this->writeTree($source, ['bootstrap/a.php' => 'new-a', 'bootstrap/b.php' => 'new-b']);
        $this->writeTree($target, ['bootstrap/a.php' => 'old-a', 'bootstrap/b.php' => 'old-b']);
        chmod($source.'/bootstrap/b.php', 0000);

        try {
            $this->packages()->applyPaths($source, $target, ['bootstrap']);
            $this->fail('Expected an unreadable release file to stop the copy.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('Could not copy file', $e->getMessage());
            // The reason PHP gave reaches the log, though the framework's error
            // handler swallows warnings silenced with `@`.
            $this->assertStringContainsString('Permission denied', $e->getMessage());
        } finally {
            chmod($source.'/bootstrap/b.php', 0644);
        }

        $this->assertSame('old-a', file_get_contents($target.'/bootstrap/a.php'));
        $this->assertSame('old-b', file_get_contents($target.'/bootstrap/b.php'));
        $this->assertSame([], $this->swapLeftovers($target));
    }

    public function test_apply_paths_recovers_what_an_interrupted_update_left(): void
    {
        $source = $this->scratch.'/source';
        $target = $this->scratch.'/target';
        $this->writeTree($source, ['index.php' => 'new-index']);
        $this->writeTree($target, [
            // Killed between the two renames of a directory swap.
            'bootstrap.wgw-old/app.php' => 'old-bootstrap',
            // Killed while copying.
            'index.php' => 'old-index',
            'index.php.wgw-new' => 'half',
            // Killed after the swap, before the old copy was removed.
            'packages/apps/marker.txt' => 'apps-installed',
            'packages/apps.wgw-old/marker.txt' => 'apps-before',
        ]);

        $this->packages()->applyPaths($source, $target, ['index.php', 'bootstrap', 'packages/apps']);

        $this->assertSame('new-index', file_get_contents($target.'/index.php'));
        $this->assertSame('old-bootstrap', file_get_contents($target.'/bootstrap/app.php'));
        $this->assertSame('apps-installed', file_get_contents($target.'/packages/apps/marker.txt'));
        $this->assertSame([], $this->swapLeftovers($target));
    }

    public function test_latest_from_state_requires_a_prior_check(): void
    {
        try {
            $this->packages()->latestFromState();
            $this->fail('Expected missing release metadata to fail.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('No checked update metadata found', $e->getMessage());
        }
    }

    /** @param array<string, string> $files */
    private function writeTree(string $root, array $files): void
    {
        foreach ($files as $relative => $contents) {
            $path = $root.'/'.$relative;
            if (! is_dir(dirname($path))) {
                mkdir(dirname($path), 0775, true);
            }
            file_put_contents($path, $contents);
        }
    }

    /** @return list<string> */
    private function swapLeftovers(string $root): array
    {
        $found = [];
        $items = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS),
            \RecursiveIteratorIterator::SELF_FIRST,
        );
        foreach ($items as $item) {
            $name = $item->getFilename();
            if (str_ends_with($name, UpdateRunnerPackageIo::STAGED_SUFFIX) || str_ends_with($name, UpdateRunnerPackageIo::RETIRED_SUFFIX)) {
                $found[] = substr($item->getPathname(), strlen($root) + 1);
            }
        }

        return $found;
    }

    private function packages(): UpdateRunnerPackageIo
    {
        $runner = app(UpdateRunner::class);
        $packages = (new \ReflectionProperty($runner, 'packages'))->getValue($runner);
        $this->assertInstanceOf(UpdateRunnerPackageIo::class, $packages);

        return $packages;
    }

    private function packagesWithKey(?string $path): UpdateRunnerPackageIo
    {
        $this->bindPublicKey($path);
        foreach ([UpdateRunner::class, UpdateRunnerPackageIo::class] as $abstract) {
            $this->app->forgetInstance($abstract);
        }

        return $this->packages();
    }

    private function bindPublicKey(?string $path): void
    {
        $this->app->when(UpdateRunnerPackageIo::class)->needs('$publicKeyPath')->give($path);
    }
}
