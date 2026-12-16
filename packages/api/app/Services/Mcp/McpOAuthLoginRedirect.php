<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Services\Federation\Provider\AuthorizeFlow;
use App\Services\Native\NativeClient;
use Illuminate\Http\Request;

/**
 * Safe return from the PWA login screen to Passport `/oauth/authorize`.
 *
 * SPA JWT in localStorage is not a Laravel web session. Only `/oauth/authorize`
 * (same host) is an allowed `return` target.
 *
 * The login URL carries the bare authorize path, never the authorize query.
 * The full query stays in the session (`url.intended`) and comes back from
 * `POST /oauth/session`. An encoded query inside `return` (for example
 * `%26prompt%3Dconsent`) trips common WAF XSS rules, which then answer the
 * login page with an empty 403.
 */
final class McpOAuthLoginRedirect
{
    public const AUTHORIZE_PATH = '/oauth/authorize';

    /** The login screen reads from `return` whether an assistant or the native app asks. */
    public static function spaLoginUrl(Request $request, ?string $intent = null, ?string $error = null): string
    {
        $asking = parse_url(self::relativeAuthorize($request), PHP_URL_PATH);
        $query = [
            'return' => $asking === NativeClient::AUTHORIZE_PATH ? NativeClient::AUTHORIZE_PATH : self::AUTHORIZE_PATH,
        ];
        if (is_string($intent) && $intent !== '') {
            $query['intent'] = $intent;
        }
        if (is_string($error) && $error !== '') {
            $query['error'] = $error;
        }

        return '/login?'.http_build_query($query);
    }

    public static function relativeAuthorize(Request $request): string
    {
        $intended = (string) $request->session()->get('url.intended', self::AUTHORIZE_PATH);

        return self::sanitize($intended, $request);
    }

    public static function sanitize(string $intended, Request $request): string
    {
        $intended = trim($intended);
        if ($intended === '') {
            return self::AUTHORIZE_PATH;
        }

        if (str_starts_with($intended, '/') && ! str_starts_with($intended, '//')) {
            return self::authorizeRelative($intended);
        }

        $parts = parse_url($intended);
        if (! isset($parts['host'])) {
            return self::AUTHORIZE_PATH;
        }
        if (strcasecmp($parts['host'], $request->getHost()) !== 0) {
            return self::AUTHORIZE_PATH;
        }

        $path = (string) ($parts['path'] ?? self::AUTHORIZE_PATH);
        $query = isset($parts['query']) && $parts['query'] !== ''
            ? '?'.$parts['query']
            : '';
        $fragment = isset($parts['fragment']) && $parts['fragment'] !== ''
            ? '#'.$parts['fragment']
            : '';

        return self::authorizeRelative($path.$query.$fragment);
    }

    private static function authorizeRelative(string $relative): string
    {
        $path = parse_url($relative, PHP_URL_PATH);
        // The workspace sign-in authorize step (Epic #2569) shares this web sign-in.
        // So does the sign-in of a native client.
        if (! in_array($path, [self::AUTHORIZE_PATH, AuthorizeFlow::AUTHORIZE_PATH, NativeClient::AUTHORIZE_PATH], true)) {
            return self::AUTHORIZE_PATH;
        }

        return $relative;
    }
}
