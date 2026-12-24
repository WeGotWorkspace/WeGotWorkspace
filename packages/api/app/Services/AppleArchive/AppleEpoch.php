<?php

declare(strict_types=1);

namespace App\Services\AppleArchive;

/**
 * Core Data stores dates as seconds since 2001-01-01 00:00:00 UTC.
 */
final class AppleEpoch
{
    public const OFFSET = 978_307_200;

    public static function toUnix(float|int $seconds): int
    {
        return (int) floor($seconds) + self::OFFSET;
    }

    /** @return array{year: int, month: int, day: int} */
    public static function toDateParts(float|int $seconds): array
    {
        $date = (new \DateTimeImmutable('@'.self::toUnix($seconds)))->setTimezone(new \DateTimeZone('UTC'));

        return ['year' => (int) $date->format('Y'), 'month' => (int) $date->format('n'), 'day' => (int) $date->format('j')];
    }
}
