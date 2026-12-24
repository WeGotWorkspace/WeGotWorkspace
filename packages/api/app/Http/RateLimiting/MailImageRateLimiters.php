<?php

declare(strict_types=1);

namespace App\Http\RateLimiting;

use App\Http\Middleware\AuthenticateWgwApi;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;

/**
 * `wgw-mail-images` (#401): remote images through the proxy, per user. A newsletter can carry
 * dozens; the browser keeps each one for 30 days, so only a first open costs requests.
 */
final class MailImageRateLimiters
{
    public const NAME = 'wgw-mail-images';

    public const REQUESTS_PER_MINUTE = 300;

    public static function register(): void
    {
        RateLimiter::for(self::NAME, static function (Request $request): Limit {
            $principal = $request->attributes->get(AuthenticateWgwApi::PRINCIPAL_ATTRIBUTE);
            $user = is_array($principal) && is_string($principal['username'] ?? null) ? $principal['username'] : (string) $request->ip();

            return Limit::perMinute(self::REQUESTS_PER_MINUTE)->by('mail-images|'.$user);
        });
    }
}
