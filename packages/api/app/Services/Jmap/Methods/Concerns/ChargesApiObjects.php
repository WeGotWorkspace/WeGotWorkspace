<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Http\RateLimiting\WgwApiRateLimiters;

/**
 * The REST write budget for calendar writes that fetch a URL or send mail: the
 * request was counted once on `wgw-api`, and every write after the first in the
 * whole request (across calls and methods) costs one more hit
 * ({@see WgwApiRateLimiters::consumeApiObject()}), as it would as its own REST
 * call. The counter is the one {@see AppliesChargedSetEntries} keeps.
 */
trait ChargesApiObjects
{
    /**
     * False when this write is not the request's first and the budget is spent.
     */
    private function chargeApiObject(string $username): bool
    {
        $request = request();
        $n = (int) $request->attributes->get('jmap.chargedSetEntries', 0);
        $request->attributes->set('jmap.chargedSetEntries', $n + 1);

        return $n === 0 || WgwApiRateLimiters::consumeApiObject($username);
    }

    /**
     * @return array<string, mixed>
     */
    private static function budgetSpent(): array
    {
        return ['type' => 'rateLimit', 'description' => 'Too many requests.', 'retryAfter' => 60];
    }
}
