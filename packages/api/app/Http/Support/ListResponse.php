<?php

declare(strict_types=1);

namespace App\Http\Support;

use Illuminate\Http\JsonResponse;

/**
 * A list response: `{ "list": [...], ...paging fields }` (#3085,
 * .agents/skills/api/rest-design.md "Conventions").
 *
 * `$legacy` holds a list's old top-level key, sent next to `list` for one
 * release so a cached older app keeps working (#3120). Remove it in the
 * release after; the old keys are `deprecated` in the OpenAPI document.
 */
final class ListResponse
{
    /**
     * @param  array<mixed>  $items  items in order; keys are dropped
     * @param  array<string, mixed>  $extra  paging fields such as nextCursor or nextBefore
     * @param  array<string, mixed>  $legacy  old key => its old value, for one release
     */
    public static function json(array $items, array $extra = [], array $legacy = [], int $status = 200): JsonResponse
    {
        return new JsonResponse(['list' => array_values($items)] + $extra + $legacy, $status);
    }
}
