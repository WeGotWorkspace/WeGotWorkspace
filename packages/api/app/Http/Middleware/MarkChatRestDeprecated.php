<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The REST chat routes the app no longer calls are deprecated (RFC 9745): it
 * reads and writes chat with ChatChannel and ChatMessage on the JMAP endpoint
 * (#3218). The routes stay for scripts and load tests that still call them;
 * every answer says so and names its successor.
 */
final class MarkChatRestDeprecated
{
    /** 2026-12-28T00:00:00Z, when JMAP replaced these routes in the app. */
    public const DEPRECATED_AT = 1798416000;

    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);
        $response->headers->set('Deprecation', '@'.self::DEPRECATED_AT);
        $response->headers->set('Link', '</api/v1/jmap>; rel="successor-version"', false);

        return $response;
    }
}
