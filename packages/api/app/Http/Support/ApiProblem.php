<?php

declare(strict_types=1);

namespace App\Http\Support;

use Illuminate\Http\JsonResponse;
use Symfony\Component\HttpFoundation\Response;

/**
 * The one REST error body: RFC 9457 problem details on application/problem+json,
 * with our stable machine code as the `code` extension (#3142). For one release
 * the body also carries the old `error` (the same sentence as `detail`); clients
 * read `detail` and classify on the status and `code`.
 * Contract: `.agents/skills/api/rest-design.md` ("Errors: RFC 9457 problem details").
 */
final class ApiProblem
{
    public const CONTENT_TYPE = 'application/problem+json';

    /**
     * @param  array<string, mixed>  $extensions  Extra members (an import's `list`, a conflict's state).
     * @return array<string, mixed>
     */
    public static function body(int $status, string $detail, ?string $code = null, array $extensions = []): array
    {
        $body = [
            'type' => 'about:blank',
            'title' => Response::$statusTexts[$status] ?? 'Error',
            'status' => $status,
            'detail' => $detail,
            'code' => $code ?? self::codeFor($status),
            // Deprecated, kept one release (#3142): the sentence under its old name.
            'error' => $detail,
        ];

        return $body + $extensions;
    }

    /**
     * @param  array<string, mixed>  $extensions
     * @param  array<string, string|int>  $headers
     */
    public static function response(int $status, string $detail, ?string $code = null, array $extensions = [], array $headers = []): JsonResponse
    {
        return self::json(self::body($status, $detail, $code, $extensions), $status, $headers);
    }

    /**
     * A problem body built elsewhere (an exception's), sent with the problem content type.
     *
     * @param  array<string, mixed>  $body
     * @param  array<string, string|int>  $headers
     */
    public static function json(array $body, int $status, array $headers = []): JsonResponse
    {
        return response()->json($body, $status, ['Content-Type' => self::CONTENT_TYPE] + $headers);
    }

    /** The machine code a status implies when the thrower named none. */
    public static function codeFor(int $status): string
    {
        return match ($status) {
            400 => 'bad_request',
            401 => 'unauthorized',
            403 => 'forbidden',
            404 => 'not_found',
            405 => 'method_not_allowed',
            409 => 'conflict',
            412 => 'precondition_failed',
            413 => 'post_too_large',
            422 => 'unprocessable',
            423 => 'locked',
            428 => 'precondition_required',
            429 => 'rate_limited',
            503 => 'service_unavailable',
            default => $status >= 500 ? 'server_error' : 'bad_request',
        };
    }
}
