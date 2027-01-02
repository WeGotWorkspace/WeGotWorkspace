<?php

declare(strict_types=1);

namespace App\Http\RateLimiting;

use App\Exceptions\ApiHttpException;
use Illuminate\Support\Facades\RateLimiter;

/**
 * `wgw-versions-write` (Epic #2399, spec § API, Checkpoint upload limits):
 * per principal, not per address. Checkpoint uploads have their own 30 per
 * minute; saving, renaming and restoring versions share another 30. History
 * does not count toward storage yet, so this keeps one editor from filling
 * `wgw_data`. Since #3225 the writes are JMAP methods, so one counted call
 * is one FileVersion/set, FileVersion/restore or FileVersion/importCheckpoints.
 * Over the limit is 429 `rate_limited` with `Retry-After` (the method error
 * carries it as `retryAfter`).
 */
final class VersionRateLimiters
{
    public const WRITE = 'wgw-versions-write';

    public const REQUESTS_PER_MINUTE = 30;

    public const VERSIONS = 'versions';

    public const CHECKPOINTS = 'checkpoints';

    /** Counts one write in `$bucket`; throws 429 when the minute is full. */
    public static function hit(string $bucket, string $username): void
    {
        $key = self::WRITE.'|'.$bucket.'|user:'.$username;
        if (RateLimiter::tooManyAttempts($key, self::REQUESTS_PER_MINUTE)) {
            throw new ApiHttpException(429, 'Too many version writes. Try again shortly.', 'rate_limited', [], [
                'Retry-After' => max(1, RateLimiter::availableIn($key)),
            ]);
        }
        RateLimiter::hit($key, 60);
    }
}
