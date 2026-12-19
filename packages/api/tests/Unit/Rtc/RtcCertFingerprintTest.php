<?php

declare(strict_types=1);

namespace Tests\Unit\Rtc;

use App\Services\Rtc\Signaling\RtcCertFingerprint;
use PHPUnit\Framework\TestCase;

final class RtcCertFingerprintTest extends TestCase
{
    private const BYTES = 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';

    public function test_normalize_keeps_a_sha256_fingerprint_upper_cased(): void
    {
        $this->assertSame('sha-256 '.self::BYTES, RtcCertFingerprint::normalize('sha-256 '.self::BYTES));
        $this->assertSame('sha-256 '.self::BYTES, RtcCertFingerprint::normalize('SHA-256 '.strtolower(self::BYTES)));
        $this->assertSame('sha-256 '.self::BYTES, RtcCertFingerprint::normalize(' sha-256 '.self::BYTES.' '));
    }

    public function test_normalize_rejects_other_algorithms_and_lengths(): void
    {
        $this->assertSame('', RtcCertFingerprint::normalize('sha-1 '.substr(self::BYTES, 0, 59)));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-512 '.self::BYTES));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-256 '.substr(self::BYTES, 3)));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-256 '.self::BYTES.':00'));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-256 '.str_replace(':', '', self::BYTES)));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-256 '.str_replace('AB', 'GZ', self::BYTES)));
    }

    public function test_normalize_drops_anything_that_is_not_a_short_string(): void
    {
        $this->assertSame('', RtcCertFingerprint::normalize(null));
        $this->assertSame('', RtcCertFingerprint::normalize(['sha-256', self::BYTES]));
        $this->assertSame('', RtcCertFingerprint::normalize(''));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-256  '.self::BYTES));
        $this->assertSame('', RtcCertFingerprint::normalize('sha-256 '.self::BYTES."\nx"));
        $this->assertSame('', RtcCertFingerprint::normalize(str_repeat('a', 500)));
    }
}
