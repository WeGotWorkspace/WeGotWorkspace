<?php

declare(strict_types=1);

namespace Tests\Unit\Jmap;

use App\Services\Jmap\Blobs\JmapBlobLimits;
use App\Services\Jmap\JmapCapabilities;
use Tests\TestCase;

/**
 * Limit derivation (#1500): maxSizeUpload is the smaller of the config value
 * and post_max_size, the step budget follows max_execution_time, and
 * maxDataSources never drops below 1 nor the RFC floor of 64.
 */
final class JmapBlobLimitsTest extends TestCase
{
    private string $previousTimeLimit = '0';

    protected function setUp(): void
    {
        parent::setUp();
        $this->previousTimeLimit = (string) ini_get('max_execution_time');
    }

    protected function tearDown(): void
    {
        ini_set('max_execution_time', $this->previousTimeLimit);
        parent::tearDown();
    }

    public function test_max_size_upload_is_the_smaller_of_config_and_post_max_size(): void
    {
        config(['wgw.jmap.max_size_upload' => 25_000_000]);

        $this->assertSame(8 * 1024 * 1024, JmapBlobLimits::maxSizeUpload('8M'));
        $this->assertSame(25_000_000, JmapBlobLimits::maxSizeUpload('64M'));
    }

    public function test_max_size_request_is_5_mb_but_never_above_post_max_size(): void
    {
        config(['wgw.jmap.max_size_request' => 5_000_000]);

        $this->assertSame(5_000_000, JmapBlobLimits::maxSizeRequest('32M'));
        $this->assertSame(4 * 1024 * 1024, JmapBlobLimits::maxSizeRequest('4M'));
        $this->assertSame(5_000_000, JmapBlobLimits::maxSizeRequest('0'));
        $this->assertSame(4 * 1024 * 1024, JmapCapabilities::coreCapability('4M')['maxSizeRequest'], 'the session advertises the effective value');
        $this->assertSame(5_000_000, JmapCapabilities::coreCapability('32M')['maxSizeRequest']);
    }

    public function test_post_max_size_zero_or_unlimited_is_ignored(): void
    {
        config(['wgw.jmap.max_size_upload' => 25_000_000]);

        $this->assertSame(25_000_000, JmapBlobLimits::maxSizeUpload('0'));
        $this->assertSame(25_000_000, JmapBlobLimits::maxSizeUpload(''));
    }

    public function test_step_budget_follows_max_execution_time(): void
    {
        config(['wgw.jmap.step_time_share' => 0.5, 'wgw.jmap.step_throughput_bytes' => 8 * 1024 * 1024]);

        ini_set('max_execution_time', '30');
        $this->assertSame(120 * 1024 * 1024, JmapBlobLimits::stepBudgetBytes());

        ini_set('max_execution_time', '0');
        config(['wgw.jmap.step_unlimited_seconds' => 60]);
        $this->assertSame(240 * 1024 * 1024, JmapBlobLimits::stepBudgetBytes());
    }

    public function test_step_max_seconds_never_exceeds_the_time_share_of_the_time_limit(): void
    {
        config(['wgw.jmap.step_time_share' => 0.5, 'wgw.jmap.step_max_seconds' => 5]);

        ini_set('max_execution_time', '30');
        $this->assertSame(5.0, JmapBlobLimits::stepMaxSeconds());

        ini_set('max_execution_time', '6');
        $this->assertSame(3.0, JmapBlobLimits::stepMaxSeconds());

        ini_set('max_execution_time', '30');
        config(['wgw.jmap.step_max_seconds' => 60]);
        $this->assertSame(15.0, JmapBlobLimits::stepMaxSeconds());
    }

    public function test_step_max_seconds_of_zero_or_less_means_the_default(): void
    {
        ini_set('max_execution_time', '30');
        config(['wgw.jmap.step_time_share' => 0.5]);

        config(['wgw.jmap.step_max_seconds' => 0]);
        $this->assertSame(5.0, JmapBlobLimits::stepMaxSeconds());
        config(['wgw.jmap.step_max_seconds' => -1]);
        $this->assertSame(5.0, JmapBlobLimits::stepMaxSeconds());
    }

    public function test_max_data_sources_has_the_rfc_floor_and_a_ceiling(): void
    {
        ini_set('max_execution_time', '30');
        config(['wgw.jmap.step_time_share' => 0.5, 'wgw.jmap.step_throughput_bytes' => 8 * 1024 * 1024]);

        // A budget that covers fewer than 64 parts still advertises 64.
        config(['wgw.jmap.max_size_upload' => 100 * 1024 * 1024]);
        $this->assertSame(64, JmapBlobLimits::maxDataSources());

        // Never 0, even when one part is larger than the whole budget.
        config(['wgw.jmap.max_size_upload' => PHP_INT_MAX]);
        $this->assertSame(64, JmapBlobLimits::maxDataSources());

        // Tiny parts are capped.
        config(['wgw.jmap.max_size_upload' => 1]);
        $this->assertSame(JmapBlobLimits::MAX_DATA_SOURCES, JmapBlobLimits::maxDataSources());
    }

    public function test_max_size_blob_set_has_no_limit_by_default_and_can_be_set(): void
    {
        config(['wgw.jmap.max_size_blob_set' => null]);
        $this->assertNull(JmapBlobLimits::maxSizeBlobSet());

        config(['wgw.jmap.max_size_blob_set' => '']);
        $this->assertNull(JmapBlobLimits::maxSizeBlobSet());

        config(['wgw.jmap.max_size_blob_set' => 'null']);
        $this->assertNull(JmapBlobLimits::maxSizeBlobSet());

        // 0 is no limit too, as the client reads it: a limit of 0 octets
        // would refuse every non-empty upload.
        config(['wgw.jmap.max_size_blob_set' => '0']);
        $this->assertNull(JmapBlobLimits::maxSizeBlobSet());
        config(['wgw.jmap.max_size_blob_set' => 0]);
        $this->assertNull(JmapBlobLimits::maxSizeBlobSet());

        config(['wgw.jmap.max_size_blob_set' => '4000000000']);
        $this->assertSame(4_000_000_000, JmapBlobLimits::maxSizeBlobSet());
    }
}
