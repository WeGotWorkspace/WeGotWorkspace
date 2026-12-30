<?php

declare(strict_types=1);

namespace App\Services\Update;

use Illuminate\Support\Facades\Cache;

/**
 * Free space and free files left in the hosting account's quota, from
 * `quota -s`.
 *
 * Reading it starts a shell. The admin update page polls its state every few
 * seconds, so that path reads the cached value (at most one shell per
 * {@see self::CACHE_SECONDS}); applying an update reads it fresh (#2150).
 */
final class HostingQuotaProbe
{
    public const CACHE_KEY = 'wgw.update.hosting_quota_free_bytes';

    public const CACHE_SECONDS = 300;

    public function __construct(private readonly string $command = 'quota -s 2>/dev/null') {}

    /** Runs the command now and stores the answer for the cached reads. */
    public function freeBytes(): ?int
    {
        return $this->free()['bytes'];
    }

    /**
     * Free bytes and free files, read now; the answer is stored for the
     * cached reads.
     *
     * @return array{bytes: ?int, inodes: ?int}
     */
    public function free(): array
    {
        $free = $this->read();
        try {
            Cache::put(self::CACHE_KEY, $free, self::CACHE_SECONDS);
        } catch (\Throwable) {
            // A cache that cannot be written only costs the next poll a shell.
        }

        return $free;
    }

    /** The last answer if it is younger than {@see self::CACHE_SECONDS}, else a fresh one. */
    public function cachedFreeBytes(): ?int
    {
        try {
            $cached = Cache::get(self::CACHE_KEY);
        } catch (\Throwable) {
            $cached = null;
        }
        if (is_array($cached) && array_key_exists('bytes', $cached)) {
            $bytes = $cached['bytes'];

            return is_int($bytes) ? $bytes : null;
        }

        return $this->freeBytes();
    }

    /** @return array{bytes: ?int, inodes: ?int} */
    private function read(): array
    {
        if (! function_exists('shell_exec')) {
            return ['bytes' => null, 'inodes' => null];
        }
        $output = @shell_exec($this->command);
        if (! is_string($output) || trim($output) === '') {
            return ['bytes' => null, 'inodes' => null];
        }

        return self::parse($output);
    }

    /** Free bytes under the first filesystem line of `quota -s` output that has a limit. */
    public static function parseFreeBytes(string $output): ?int
    {
        return self::parse($output)['bytes'];
    }

    /**
     * Free bytes and free files under the first filesystem line of `quota -s`
     * output that has a limit. The lower of the soft and hard limit counts:
     * past the soft limit the host refuses writes once the grace period ends.
     * A long device name sits on a line of its own, its numbers on the next.
     *
     * @return array{bytes: ?int, inodes: ?int}
     */
    public static function parse(string $output): array
    {
        $lines = preg_split('/\R/', $output) ?: [];
        $pending = null;
        foreach ($lines as $line) {
            $trimmed = trim((string) $line);
            if ($pending !== null) {
                $trimmed = $pending.' '.$trimmed;
                $pending = null;
            }
            if ($trimmed === '' || $trimmed[0] !== '/') {
                continue;
            }
            $parts = preg_split('/\s+/', $trimmed) ?: [];
            if (count($parts) === 1) {
                $pending = $trimmed;

                continue;
            }
            if (count($parts) < 4) {
                continue;
            }
            $used = self::parseSizeToken($parts[1]);
            $cap = self::lowestLimit(self::parseSizeToken($parts[2]), self::parseSizeToken($parts[3]));
            if (! is_int($used) || $cap === null) {
                continue;
            }

            return ['bytes' => max(0, $cap - $used), 'inodes' => self::freeFiles(array_slice($parts, 4))];
        }

        return ['bytes' => null, 'inodes' => null];
    }

    /**
     * The files columns after the space columns: used, quota, limit, with a
     * grace column in front when the space quota is exceeded.
     *
     * @param  list<string>  $parts
     */
    private static function freeFiles(array $parts): ?int
    {
        if ($parts !== [] && self::isGraceToken($parts[0])) {
            array_shift($parts);
        }
        if (count($parts) < 3) {
            return null;
        }
        $used = self::parseCountToken($parts[0]);
        $cap = self::lowestLimit(self::parseCountToken($parts[1]), self::parseCountToken($parts[2]));
        if (! is_int($used) || $cap === null) {
            return null;
        }

        return max(0, $cap - $used);
    }

    private static function lowestLimit(?int $soft, ?int $hard): ?int
    {
        $limits = array_filter([$soft, $hard], static fn (?int $limit): bool => is_int($limit) && $limit > 0);

        return $limits === [] ? null : min($limits);
    }

    /** `none`, `6days`, `13:45`: the grace column, not a number. */
    private static function isGraceToken(string $token): bool
    {
        return preg_match('/^(none|\d+\s*(days?|hours?|min(utes?)?|weeks?|s)|\d+:\d+)$/i', trim($token)) === 1;
    }

    /** A file count from `quota -s` (`1000`, `12k`, `1.5m*`); suffixes count in thousands. */
    public static function parseCountToken(string $token): ?int
    {
        $clean = rtrim(trim($token), '*');
        if (preg_match('/^([0-9]+(?:\.[0-9]+)?)([kmgt]?)$/i', $clean, $m) !== 1) {
            return null;
        }
        $power = match (strtolower($m[2])) {
            'k' => 1,
            'm' => 2,
            'g' => 3,
            't' => 4,
            default => 0,
        };

        return max(0, (int) round((float) $m[1] * (1000 ** $power)));
    }

    /** A size from `quota -s` (`1024`, `512M`, `2.5G*`) in bytes; bare numbers are KiB. */
    public static function parseSizeToken(string $token): ?int
    {
        $clean = rtrim(trim($token), '*');
        if ($clean === '' || $clean === '-' || strcasecmp($clean, 'none') === 0) {
            return null;
        }
        if (preg_match('/^([0-9]+(?:\.[0-9]+)?)([KMGTP]?)(?:i?B)?$/i', $clean, $m) !== 1) {
            if (preg_match('/^[0-9]+$/', $clean) === 1) {
                return (int) $clean * 1024;
            }

            return null;
        }
        $value = (float) $m[1];
        $unit = strtoupper($m[2]);
        $power = match ($unit) {
            'K' => 1,
            'M' => 2,
            'G' => 3,
            'T' => 4,
            'P' => 5,
            default => 0,
        };
        $bytes = (int) round($value * (1024 ** $power));

        return max(0, $bytes);
    }
}
