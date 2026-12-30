<?php

declare(strict_types=1);

namespace App\Http\Support;

use Illuminate\Http\JsonResponse;

/**
 * A list response: `{ "list": [...], ...paging fields }` (#3085,
 * .agents/skills/api/rest-design.md "Conventions").
 */
final class ListResponse
{
    /**
     * @param  array<mixed>  $items  items in order; keys are dropped
     * @param  array<string, mixed>  $extra  paging fields such as nextCursor or nextBefore
     */
    public static function json(array $items, array $extra = [], int $status = 200): JsonResponse
    {
        return new JsonResponse(['list' => array_values($items)] + $extra, $status);
    }
}
