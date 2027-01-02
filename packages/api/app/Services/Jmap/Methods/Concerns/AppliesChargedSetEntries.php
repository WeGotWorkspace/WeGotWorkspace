<?php

declare(strict_types=1);

namespace App\Services\Jmap\Methods\Concerns;

use App\Exceptions\ApiHttpException;
use App\Http\RateLimiting\WgwApiRateLimiters;
use App\Services\Jmap\JmapSetErrors;

/**
 * One /set entry at a time, with the REST write budget: the request was
 * counted once on `wgw-api`, and every object after the first in the whole request (across /set calls) costs one more
 * hit ({@see WgwApiRateLimiters::consumeApiObject()}), as it would as its own
 * REST call. A spent budget is a `rateLimit` SetError for that object only.
 */
trait AppliesChargedSetEntries
{
    private const CHARGED_ENTRIES_ATTRIBUTE = 'jmap.chargedSetEntries';

    /**
     * The count of charged /set entries (chat writes, Drive shares and
     * invitations) so far in this HTTP request, across every /set call of it:
     * the first rides on the request's own `wgw-api` hit.
     */
    private function nextChargedEntry(): int
    {
        $request = request();
        $n = (int) $request->attributes->get(self::CHARGED_ENTRIES_ATTRIBUTE, 0);
        $request->attributes->set(self::CHARGED_ENTRIES_ATTRIBUTE, $n + 1);

        return $n;
    }

    /**
     * @template T
     *
     * @param  callable(): T  $write
     * @param  (callable(ApiHttpException): array<string, mixed>)|null  $toSetError  the SetError of a refusal; the generic map when null
     * @return array{0: T|null, 1: array<string, mixed>|null} the write's value, or the SetError
     */
    private function applyCharged(string $username, callable $write, ?callable $toSetError = null): array
    {
        if ($this->nextChargedEntry() > 0 && ! WgwApiRateLimiters::consumeApiObject($username)) {
            return [null, ['type' => 'rateLimit', 'description' => 'Too many requests.']];
        }
        try {
            return [$write(), null];
        } catch (ApiHttpException $e) {
            return [null, $toSetError !== null ? $toSetError($e) : JmapSetErrors::fromApiException($e)];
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
