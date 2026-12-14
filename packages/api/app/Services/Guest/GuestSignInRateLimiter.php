<?php

declare(strict_types=1);

namespace App\Services\Guest;

use App\Services\Auth\LoginRateLimiter;
use Illuminate\Cache\RateLimiter;

/**
 * Limits on requesting a guest sign-in link (Epic #2840): per client address, and per email
 * address. No key holds the raw email: each is an HMAC under the app key, so the cache does not
 * list who has been sent links.
 *
 * The per-email limit would let anyone stop a named guest from getting a link. The address the
 * guest last completed a sign-in from is exempt from it, so the guest still gets in from there.
 * Only issuing a link is limited; consuming one is single-use and expires on its own.
 */
final class GuestSignInRateLimiter
{
    public const int IP_LIMIT = 20;

    public const int EMAIL_LIMIT = 5;

    public const int DECAY_SECONDS = 900;

    public function __construct(private RateLimiter $rateLimiter) {}

    public function allow(string $emailNormalized, string $ip, bool $isOwnersLastAddress): bool
    {
        if ($this->isDisabled()) {
            return true;
        }

        $ipKey = 'guest-sign-in-ip:'.self::hashKey($ip !== '' ? $ip : 'unknown');
        $emailKey = 'guest-sign-in-email:'.self::hashKey($emailNormalized);

        if ($this->rateLimiter->tooManyAttempts($ipKey, self::IP_LIMIT)) {
            return false;
        }
        if (! $isOwnersLastAddress && $this->rateLimiter->tooManyAttempts($emailKey, self::EMAIL_LIMIT)) {
            return false;
        }

        $this->rateLimiter->hit($ipKey, self::DECAY_SECONDS);
        if (! $isOwnersLastAddress) {
            $this->rateLimiter->hit($emailKey, self::DECAY_SECONDS);
        }

        return true;
    }

    /** The one hash of an address or email used for limiter keys and the last sign-in address. */
    public static function hashKey(string $value): string
    {
        return hash_hmac('sha256', $value, (string) config('app.key'));
    }

    private function isDisabled(): bool
    {
        return LoginRateLimiter::throttleDisabled();
    }
}
