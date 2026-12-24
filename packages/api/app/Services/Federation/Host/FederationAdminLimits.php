<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Exceptions\ApiHttpException;
use Illuminate\Support\Facades\RateLimiter;

/**
 * Budget for the one outbound fetch an admin can start: adding a partner. The key is the
 * signed-in admin's username (server minted, not caller input); the fetch is already limited to a
 * public https address by {@see HttpPartnerDiscovery}, this stops an admin session from being
 * used as a request relay.
 */
final class FederationAdminLimits
{
    private const PARTNER_ADDS_PER_MINUTE = 10;

    private const WINDOW_SECONDS = 60;

    public static function consumePartnerAdd(string $adminUsername): void
    {
        $key = 'federation-partner-add:user:'.$adminUsername;
        if (RateLimiter::tooManyAttempts($key, self::PARTNER_ADDS_PER_MINUTE)) {
            throw new ApiHttpException(
                429,
                'Too many requests.',
                'rate_limited',
                [],
                ['Retry-After' => max(1, RateLimiter::availableIn($key))],
            );
        }
        RateLimiter::hit($key, self::WINDOW_SECONDS);
    }
}
