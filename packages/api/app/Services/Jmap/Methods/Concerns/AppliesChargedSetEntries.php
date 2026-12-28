<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Services\Jmap\JmapSetErrors;

/**
 * One /set entry at a time, with the REST write budget: the request was
 * counted once on `wgw-api`, and every object after the first costs one more
 * hit ({@see WgwApiRateLimiters::consumeApiObject()}), as it would as its own
 * REST call. A spent budget is a `rateLimit` SetError for that object only.
 */
trait AppliesChargedSetEntries
{
    private int $chargedEntries = 0;

    private function resetChargedEntries(): void
    {
        $this->chargedEntries = 0;
    }

    /**
     * @template T
     *
     * @param  callable(): T  $write
     * @return array{0: T|null, 1: array<string, mixed>|null} the write's value, or the SetError
     */
    private function applyCharged(string $username, callable $write): array
    {
        if ($this->chargedEntries++ > 0 && ! WgwApiRateLimiters::consumeApiObject($username)) {
            return [null, ['type' => 'rateLimit', 'description' => 'Too many requests.']];
        }
        try {
            return [$write(), null];
        } catch (ApiHttpException $e) {
            return [null, JmapSetErrors::fromApiException($e)];
        } catch (\Throwable $e) {
            return [null, JmapSetErrors::serverFail($e)];
        }
    }

    /**
     * @return array<string, mixed>
     */
    private static function entryMustBeObject(string $what): array
    {
        return [
            'type' => 'invalidProperties',
            'description' => $what.' entry must be an object.',
            'properties' => [],
        ];
    }
}
