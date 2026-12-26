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
    /** When the `data` copy was deprecated: Unix seconds, sent as an RFC 9745 structured Date. */
    public const DEPRECATED_AT = 1798243200;

    /** Mark a transition response with `Deprecation: @<unix-seconds>` (RFC 9745). */
    public static function deprecated(JsonResponse $response): JsonResponse
    {
        $response->headers->set('Deprecation', '@'.self::DEPRECATED_AT);

        return $response;
    }

    /**
     * @param  array<string, mixed>  $resource
     * @param  mixed  $legacy  What the old `data` field held, when that is not the resource itself.
     */
    public static function withLegacyData(array $resource, int $status = 200, mixed $legacy = null): JsonResponse
    {
        return self::deprecated(new JsonResponse($resource + ['data' => $legacy ?? $resource], $status));
    }
}
