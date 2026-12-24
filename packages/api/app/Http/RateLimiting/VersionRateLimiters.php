<?php

declare(strict_types=1);

namespace App\Http\RateLimiting;

use App\Http\Middleware\AuthenticateWgwApi;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;

/**
 * `wgw-versions-write` (Epic #2399, spec § API, Checkpoint upload limits):
 * per principal, not per address. Checkpoint uploads have their own 30 per
 * minute; saving, renaming and restoring versions share another 30. History
 * does not count toward storage yet, so this keeps one editor from filling
 * `wgw_data`. Over the limit is 429 `rate_limited` with `Retry-After`.
 */
final class VersionRateLimiters
{
    public const WRITE = 'wgw-versions-write';

    public const REQUESTS_PER_MINUTE = 30;

    public static function register(): void
    {
        RateLimiter::for(self::WRITE, static function (Request $request): Limit {
            $bucket = $request->is('api/v1/files/versions/checkpoints') ? 'checkpoints' : 'versions';

            return Limit::perMinute(self::REQUESTS_PER_MINUTE)->by($bucket.'|'.self::principal($request));
        });
    }

    private static function principal(Request $request): string
    {
        $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
        if (is_array($principal) && is_string($principal['username'] ?? null) && $principal['username'] !== '') {
            return 'user:'.$principal['username'];
        }
        $ip = $request->ip();

        return 'ip:'.(is_string($ip) && $ip !== '' ? $ip : 'unknown');
    }
}
