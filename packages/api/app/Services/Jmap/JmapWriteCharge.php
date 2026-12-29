<?php

declare(strict_types=1);

namespace App\Services\Jmap;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;

/**
 * The REST write budget for writes batched into one JMAP request: the request
 * was counted once on `wgw-api`, and every write after the first in the whole
 * request (across method calls: chat /set entries, calendar subscriptions,
 * refreshes, invitation answers and dismissals) costs one more hit, as it would
 * as its own REST call ({@see WgwApiRateLimiters::consumeApiObject()}).
 */
final class JmapWriteCharge
{
    private const ATTRIBUTE = 'jmap.chargedWrites';

    /**
     * Counts one write; false, spending nothing, when the budget is spent.
     */
    public static function allows(string $username): bool
    {
        $request = request();
        $n = (int) $request->attributes->get(self::ATTRIBUTE, 0);
        $request->attributes->set(self::ATTRIBUTE, $n + 1);

        return $n === 0 || WgwApiRateLimiters::consumeApiObject($username);
    }

    /**
     * Counts one write, or refuses it as the REST route would: 429 with `Retry-After`.
     */
    public static function charge(string $username): void
    {
        if (! self::allows($username)) {
            throw new ApiHttpException(429, 'Too many requests.', 'rate_limited', [], [
                'Retry-After' => WgwApiRateLimiters::apiRetryAfter($username),
            ]);
        }
    }
}
