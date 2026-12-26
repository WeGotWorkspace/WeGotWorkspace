<?php

declare(strict_types=1);

namespace Tests\Unit\Support;

use App\Support\IsoTime;
use Carbon\CarbonImmutable;
use PHPUnit\Framework\TestCase;

/**
 * #3137: every time the API sends is ISO 8601 in UTC, written with a Z.
 */
final class IsoTimeTest extends TestCase
{
    public function test_unix_seconds_become_utc_with_a_z(): void
    {
        $this->assertSame('2026-10-05T12:00:00Z', IsoTime::fromUnix(1_791_201_600));
        $this->assertSame('1970-01-01T00:00:00Z', IsoTime::fromUnix(0));
    }

    public function test_unknown_unix_time_is_null(): void
    {
        $this->assertNull(IsoTime::fromUnixOrNull(0));
        $this->assertSame('2026-10-05T12:00:00Z', IsoTime::fromUnixOrNull(1_791_201_600));
    }

    public function test_a_stored_value_is_read_as_utc(): void
    {
        $this->assertSame('2026-10-05T12:00:00Z', IsoTime::fromValue('2026-10-05 12:00:00'));
        $this->assertSame('2026-10-05T10:00:00Z', IsoTime::fromValue(new CarbonImmutable('2026-10-05 12:00:00', 'Europe/Amsterdam')));
        $this->assertSame('2026-10-05T12:00:00Z', IsoTime::fromUtcString('2026-10-05 12:00:00'));
        $this->assertNull(IsoTime::fromValue(null));
        $this->assertNull(IsoTime::fromValue(''));
    }
}
