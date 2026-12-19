<?php

declare(strict_types=1);

namespace App\Services\Rtc\Signaling;

/**
 * SHA-256 fingerprint of the certificate a browser uses for every connection in one room (#2546),
 * as WebRTC writes it in `a=fingerprint`: `sha-256 AB:CD:…` with 32 bytes. Receivers are
 * planned to compare a forwarded offer or answer against it (no client does yet), so only that
 * exact shape is stored; anything else is dropped rather than kept as free text.
 */
final class RtcCertFingerprint
{
    private const PATTERN = '/^sha-256 [0-9A-F]{2}(?::[0-9A-F]{2}){31}$/D';

    public static function normalize(mixed $value): string
    {
        if (! is_string($value) || strlen($value) > 120) {
            return '';
        }
        $parts = explode(' ', trim($value));
        if (count($parts) !== 2 || strtolower($parts[0]) !== 'sha-256') {
            return '';
        }
        $fingerprint = 'sha-256 '.strtoupper($parts[1]);

        return preg_match(self::PATTERN, $fingerprint) === 1 ? $fingerprint : '';
    }
}
