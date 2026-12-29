<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The REST chat writes are deprecated (RFC 9745): the app writes chat with
 * ChatChannel/set and ChatMessage/set on the JMAP endpoint. The routes stay
 * for scripts and load tests that still call them; every answer says so
 * and names its successor.
 */
final class MarkChatRestWriteDeprecated
{
    /** 2026-12-28T00:00:00Z, when the JMAP chat writes replaced these routes. */
    public const DEPRECATED_AT = 1798416000;

    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);
        $response->headers->set('Deprecation', '@'.self::DEPRECATED_AT);
        $response->headers->set('Link', '</api/v1/jmap>; rel="successor-version"', false);

        return $response;
    }
}
