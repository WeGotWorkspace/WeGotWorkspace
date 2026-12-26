<?php

declare(strict_types=1);

namespace App\Support;

use Carbon\CarbonImmutable;
use DateTimeInterface;

/**
 * Every time the API sends is ISO 8601 in UTC with a Z (#3137).
 */
final class IsoTime
{
    private const FORMAT = 'Y-m-d\TH:i:s\Z';

    public static function fromUnix(int $seconds): string
    {
        return gmdate(self::FORMAT, $seconds);
    }

    /** Null for 0 or less: the source has no time. */
    public static function fromUnixOrNull(int $seconds): ?string
    {
        return $seconds > 0 ? self::fromUnix($seconds) : null;
    }

    public static function fromDate(DateTimeInterface $date): string
    {
        return CarbonImmutable::instance($date)->utc()->format(self::FORMAT);
    }

    /** A UTC database time such as `2026-10-05 12:00:00`. */
    public static function fromUtcString(string $value): string
    {
        return CarbonImmutable::parse($value, 'UTC')->utc()->format(self::FORMAT);
    }

    /** A stored date (a UTC database string or a date object); null when there is none. */
    public static function fromValue(mixed $value): ?string
    {
        if ($value instanceof DateTimeInterface) {
            return self::fromDate($value);
        }

        return is_string($value) && $value !== '' ? self::fromUtcString($value) : null;
    }
}
