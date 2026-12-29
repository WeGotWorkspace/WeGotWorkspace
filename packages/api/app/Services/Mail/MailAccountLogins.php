<?php

declare(strict_types=1);

namespace App\Services\Mail;

use Illuminate\Support\Facades\RateLimiter;

/**
 * Logins a request may make to a mail account's servers (save and test): ten
 * per ten minutes per account owner. The background fetch does not count.
 */
final class MailAccountLogins
{
    private const PER_WINDOW = 10;

    private const WINDOW_SECONDS = 600;

    /** Counts one login; null when allowed, else the seconds until the next one may run. */
    public function take(string $ownerType, string $ownerId): ?int
    {
        $key = 'mail-account-test:'.$ownerType.':'.$ownerId;
        if (RateLimiter::tooManyAttempts($key, self::PER_WINDOW)) {
            return max(1, RateLimiter::availableIn($key));
        }
        RateLimiter::hit($key, self::WINDOW_SECONDS);

        return null;
    }
}
