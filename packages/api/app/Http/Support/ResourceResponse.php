<?php

declare(strict_types=1);

namespace App\Http\Support;

use Illuminate\Http\JsonResponse;

/**
 * One resource, sent as itself (#3134 norm 4, .agents/skills/api/rest-design.md).
 *
 * The answers that used to wrap it in `{ "data": … }` send that copy too, for
 * one release, so a cached older app keeps working (#3138). The `data` field
 * is `deprecated` in the OpenAPI document; #3146 removes it.
 */
final class ResourceResponse
{
    /**
     * @param  array<string, mixed>  $resource
     */
    public static function withLegacyData(array $resource, int $status = 200): JsonResponse
    {
        return new JsonResponse($resource + ['data' => $resource], $status);
    }
}
