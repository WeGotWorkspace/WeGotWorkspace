<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

/**
 * A workspace address is an origin: scheme, host and an optional port. No path,
 * query, fragment or user info (workspaces under a path prefix are out of v1).
 */
final class OriginNormalizer
{
    /**
     * @return non-empty-string|null Lower-case origin without a default port, or null.
     */
    public static function normalize(string $value, bool $allowLoopbackHttp = false): ?string
    {
        $value = trim($value);
        if ($value === '' || strlen($value) > 255 || preg_match('/[\x00-\x20\x7f-\xff\\\\]/', $value) === 1) {
            return null;
        }
        $parts = self::originParts($value);
        if ($parts === null) {
            return null;
        }
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = strtolower(trim((string) ($parts['host'] ?? ''), '[]'));
        if ($host === '' || ($scheme !== 'https' && $scheme !== 'http')) {
            return null;
        }
        if ($scheme === 'http' && ! ($allowLoopbackHttp && self::isLoopbackHost($host))) {
            return null;
        }
        $port = isset($parts['port']) ? (int) $parts['port'] : null;
        if ($port !== null && $port < 1) {
            return null;
        }
        $isDefault = $port === null || ($scheme === 'https' && $port === 443) || ($scheme === 'http' && $port === 80);
        $display = str_contains($host, ':') ? '['.$host.']' : $host;

        return $scheme.'://'.$display.($isDefault ? '' : ':'.$port);
    }

    /**
     * parse_url() of an origin, or null when it carries user info, a query, a fragment or a path.
     *
     * @return array<string, mixed>|null
     */
    public static function originParts(string $value): ?array
    {
        $parts = parse_url($value);
        if (! is_array($parts)) {
            return null;
        }
        foreach (['user', 'pass', 'query', 'fragment'] as $forbidden) {
            if (isset($parts[$forbidden])) {
                return null;
            }
        }
        $path = (string) ($parts['path'] ?? '');

        return $path !== '' && $path !== '/' ? null : $parts;
    }

    public static function isLoopbackHost(string $host): bool
    {
        return in_array(strtolower(trim($host, '[]')), ['localhost', '127.0.0.1', '::1'], true);
    }

    /** Loopback `http` is accepted in local development and tests only, as elsewhere in the federation layer. */
    public static function loopbackHttpAllowed(): bool
    {
        return app()->environment(['local', 'testing']);
    }

    /**
     * Origin of an absolute URL (redirect URI, logout URI) or null when it is not a clean http(s) URL.
     * Fragments and user info are refused for every such URI.
     */
    public static function originOfUri(string $uri, bool $allowLoopbackHttp = false): ?string
    {
        if (strlen($uri) > 2048 || preg_match('/[\x00-\x20\x7f-\xff\\\\]/', $uri) === 1) {
            return null;
        }
        $parts = parse_url($uri);
        if (! is_array($parts) || isset($parts['user']) || isset($parts['pass']) || isset($parts['fragment'])) {
            return null;
        }
        if (! isset($parts['scheme'], $parts['host'])) {
            return null;
        }

        return self::normalize($parts['scheme'].'://'.$parts['host'].(isset($parts['port']) ? ':'.$parts['port'] : ''), $allowLoopbackHttp);
    }
}
