<?php

declare(strict_types=1);

namespace App\Services\Rtc\Signaling;

/**
 * Network class a peer measured for itself before joining. Stored as a hint
 * for the other peers; anything unexpected is dropped rather than stored.
 */
final class RtcNetClass
{
    /** @var list<string> */
    public const KNOWN = ['open', 'symmetric', 'udp_blocked', 'unknown'];

    /** Canonical name, from either spelling ({@see RtcSignalNames}); '' for anything else. */
    public static function normalize(mixed $value): string
    {
        if (! is_string($value)) {
            return '';
        }
        $value = RtcSignalNames::canonical($value);

        return in_array($value, self::KNOWN, true) ? $value : '';
    }
}
