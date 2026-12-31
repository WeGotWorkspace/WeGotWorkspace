<?php

declare(strict_types=1);

namespace Tests\Unit\Update;

use App\Services\Update\HostingQuotaProbe;
use App\Services\Update\UpdateRunnerFilesystem;
use Illuminate\Support\Facades\Cache;
use ReflectionMethod;
use Tests\TestCase;

final class UpdateRunnerFilesystemTest extends TestCase
{
    public function test_format_byte_count(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $method = new ReflectionMethod(UpdateRunnerFilesystem::class, 'formatByteCount');
        $method->setAccessible(true);

        $this->assertSame('0 B', $method->invoke($runner, 0));
        $this->assertSame('512 B', $method->invoke($runner, 512));
        $this->assertSame('1.0 KB', $method->invoke($runner, 1024));
    }

    public function test_parse_quota_size_token(): void
    {
        $this->assertSame(1024, HostingQuotaProbe::parseSizeToken('1K'));
        $this->assertSame(1024 * 1024, HostingQuotaProbe::parseSizeToken('1M'));
        $this->assertNull(HostingQuotaProbe::parseSizeToken('nope'));
    }

    public function test_applying_reads_the_quota_fresh_even_when_a_poll_cached_it(): void
    {
        $root = sys_get_temp_dir().'/wgw-quota-'.uniqid('', true);
        mkdir($root.'/source', 0775, true);
        mkdir($root.'/target', 0775, true);
        file_put_contents($root.'/source/index.php', str_repeat('x', 4096));
        $log = $root.'/runs.log';
        // 2 GiB used of a 2 GiB limit: nothing left.
        $this->app->instance(HostingQuotaProbe::class, new HostingQuotaProbe(
            'echo run >> '.escapeshellarg($log).'; echo "  /dev/sda1  2048M  2048M  2048M"'
        ));
        Cache::put(HostingQuotaProbe::CACHE_KEY, ['bytes' => 10 * 1024 * 1024 * 1024], HostingQuotaProbe::CACHE_SECONDS);
        $runner = $this->app->make(UpdateRunnerFilesystem::class);

        try {
            $runner->assertApplyCapacity($root.'/source', $root.'/target', ['index.php']);
            $this->fail('A full quota must stop the update.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('quota: 0 B', $e->getMessage());
        } finally {
            $runner->rmRecursive($root);
        }
        // The fresh answer replaces the cached one for the next poll.
        $this->assertSame(['bytes' => 0, 'inodes' => null], Cache::get(HostingQuotaProbe::CACHE_KEY));
    }

    public function test_rm_recursive_removes_nested_trees_and_ignores_missing_paths(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $root = sys_get_temp_dir().'/wgw-fs-'.uniqid('', true);
        mkdir($root.'/nested', 0775, true);
        file_put_contents($root.'/nested/file.txt', 'x');

        $runner->rmRecursive($root);
        $runner->rmRecursive($root.'/does-not-exist');

        $this->assertDirectoryDoesNotExist($root);
    }

    public function test_capacity_checks_report_disk_and_allow_a_small_tree(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $root = sys_get_temp_dir().'/wgw-cap-'.uniqid('', true);
        mkdir($root.'/source', 0775, true);
        mkdir($root.'/target', 0775, true);
        file_put_contents($root.'/source/index.php', '<?php ');
        file_put_contents($root.'/target/index.php', '<?php ');

        $checks = $runner->capacityChecks($root.'/target');
        $this->assertNotEmpty($checks);
        $this->assertArrayHasKey('ok', $checks[0]);
        $this->assertArrayHasKey('label', $checks[0]);
        $this->assertArrayHasKey('detail', $checks[0]);

        $runner->assertApplyCapacity($root.'/source', $root.'/target', ['index.php']);

        $runner->rmRecursive($root);
    }

    public function test_quota_parse_reads_files_and_takes_the_lower_limit(): void
    {
        $output = "Disk quotas for user wgw (uid 1000):\n"
            ."     Filesystem   space   quota   limit   grace   files   quota   limit   grace\n"
            ."      /dev/sda1   4640M   5120M   6144M           240k    250k    300k\n";

        $this->assertSame(
            ['bytes' => 480 * 1024 * 1024, 'inodes' => 10000],
            HostingQuotaProbe::parse($output),
        );
    }

    public function test_quota_parse_skips_the_grace_column_and_joins_a_wrapped_device_line(): void
    {
        $output = "Disk quotas for user wgw (uid 1000):\n"
            ."     Filesystem   space   quota   limit   grace   files   quota   limit   grace\n"
            ."/dev/mapper/vg-home\n"
            ."                5200M*  5120M   6144M   6days    1000       0    2000\n";

        $this->assertSame(['bytes' => 0, 'inodes' => 1000], HostingQuotaProbe::parse($output));
        $this->assertSame(1500, HostingQuotaProbe::parseCountToken('1.5k'));
    }

    public function test_a_full_file_quota_stops_the_update(): void
    {
        $root = sys_get_temp_dir().'/wgw-inode-'.uniqid('', true);
        mkdir($root.'/source', 0775, true);
        mkdir($root.'/target', 0775, true);
        file_put_contents($root.'/source/index.php', '<?php ');
        $this->app->instance(HostingQuotaProbe::class, new HostingQuotaProbe(
            'echo "  /dev/sda1  10M  2048M  2048M  1000  1000  1000"'
        ));
        $runner = $this->app->make(UpdateRunnerFilesystem::class);

        try {
            $runner->assertApplyCapacity($root.'/source', $root.'/target', ['index.php']);
            $this->fail('A full file quota must stop the update.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('hosting quota: 0 files left', $e->getMessage());
        } finally {
            $runner->rmRecursive($root);
        }
    }

    public function test_the_space_probe_writes_for_real_and_leaves_nothing(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $root = sys_get_temp_dir().'/wgw-probe-'.uniqid('', true);
        mkdir($root, 0775, true);

        $runner->assertSpaceWritable($root, 3 * 1024 * 1024 + 17);

        $this->assertSame(['.', '..'], scandir($root));
        $runner->rmRecursive($root);
    }

    public function test_the_quota_parser_reads_files_when_the_space_is_unlimited(): void
    {
        $output = "Filesystem space quota limit grace files quota limit grace\n/dev/sda1 1024 0 0 1000 1000 1000\n";

        $this->assertSame(['bytes' => null, 'inodes' => 0], HostingQuotaProbe::parse($output));
    }

    public function test_the_space_probe_removes_a_leftover_from_a_killed_run(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $root = sys_get_temp_dir().'/wgw-probe-'.uniqid('', true);
        mkdir($root, 0775, true);
        file_put_contents($root.'/.wgw-space-probe', str_repeat('x', 4096));

        $runner->assertSpaceWritable($root, 1024);

        $this->assertSame(['.', '..'], scandir($root));
        $runner->rmRecursive($root);
    }

    public function test_a_stale_probe_is_removed_without_reaching_the_probe(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $root = sys_get_temp_dir().'/wgw-probe-'.uniqid('', true);
        mkdir($root, 0775, true);
        file_put_contents($root.'/.wgw-space-probe', str_repeat('x', 4096));

        $runner->removeStaleSpaceProbe($root);

        $this->assertSame(['.', '..'], scandir($root));
        $runner->rmRecursive($root);
    }

    public function test_the_space_probe_stops_the_update_when_the_host_refuses_to_write(): void
    {
        FullDiskStream::register(2 * 1024 * 1024);
        $runner = $this->app->make(UpdateRunnerFilesystem::class);

        try {
            $runner->assertSpaceWritable(FullDiskStream::SCHEME.'://install', 5 * 1024 * 1024);
            $this->fail('A full disk must stop the update.');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('Insufficient free disk space', $e->getMessage());
            $this->assertStringContainsString('stopped after 2.0 MB', $e->getMessage());
            $this->assertStringContainsString('wgw-content/updates', $e->getMessage());
        } finally {
            FullDiskStream::unregister();
        }
        $this->assertSame([], FullDiskStream::$files, 'The probe file is removed.');
    }

    public function test_the_space_probe_leaves_an_unwritable_folder_to_the_copy(): void
    {
        if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
            $this->markTestSkipped('chmod cannot deny writes to the root user.');
        }
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $root = sys_get_temp_dir().'/wgw-probe-'.uniqid('', true);
        mkdir($root, 0555, true);

        try {
            $runner->assertSpaceWritable($root, 1024);
            $this->addToAssertionCount(1);
        } finally {
            chmod($root, 0775);
            $runner->rmRecursive($root);
        }
    }

    public function test_captured_errors_keep_the_reason_of_a_silenced_warning(): void
    {
        $runner = $this->app->make(UpdateRunnerFilesystem::class);
        $missing = sys_get_temp_dir().'/wgw-missing-'.uniqid('', true);

        $copied = $runner->captureErrors(static fn (): bool => @copy($missing, $missing.'.copy'));

        $this->assertFalse($copied);
        $this->assertStringContainsString('No such file or directory', $runner->lastFilesystemError());
    }
}

/** A disk that takes $capacity bytes and then refuses, as a full hosting quota does. */
final class FullDiskStream
{
    public const SCHEME = 'wgwfulldisk';

    /** @var array<string, int> */
    public static array $files = [];

    private static int $capacity = 0;

    /** @var resource|null */
    public $context;

    private string $path = '';

    public static function register(int $capacity): void
    {
        self::$capacity = $capacity;
        self::$files = [];
        stream_wrapper_register(self::SCHEME, self::class);
    }

    public static function unregister(): void
    {
        stream_wrapper_unregister(self::SCHEME);
    }

    public function stream_open(string $path, string $mode, int $options, ?string &$openedPath): bool
    {
        $this->path = $path;
        self::$files[$path] = 0;

        return true;
    }

    public function stream_write(string $data): int
    {
        $left = self::$capacity - array_sum(self::$files);
        if ($left <= 0) {
            trigger_error('fwrite(): Write of '.strlen($data).' bytes failed with errno=122 Disk quota exceeded', E_USER_NOTICE);

            return 0;
        }
        $taken = min($left, strlen($data));
        self::$files[$this->path] += $taken;

        return $taken;
    }

    public function stream_flush(): bool
    {
        return true;
    }

    public function stream_close(): void {}

    public function unlink(string $path): bool
    {
        unset(self::$files[$path]);

        return true;
    }

    /** @return array<string, int> */
    public function url_stat(string $path, int $flags): array
    {
        return ['mode' => 0040777, 'uid' => function_exists('posix_geteuid') ? posix_geteuid() : 0, 'size' => 0];
    }
}
