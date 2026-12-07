<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Support\Net\HostNormalizer;

/**
 * A workspace address is an origin: scheme, host, optional port, no path (decided Q8). This turns
 * what an admin typed into one spelling, or null. Only https is accepted, plus http to a loopback
 * name when APP_ENV is `local` or `testing` (two instances on one machine). A bare `work.example`
 * means https. IP literals, single-label names, user info, a path, a query and a fragment are
 * refused: they cannot be a public https workspace.
 */
final class WorkspaceAddress
{
    private const MAX_LENGTH = 255;

    public static function normalize(string $raw): ?string
    {
        $raw = trim($raw, " \t\n\r");
        if ($raw === '' || strlen($raw) > self::MAX_LENGTH || preg_match('/[\x00-\x20\x7f\\\\]/', $raw) === 1) {
            return null;
        }
        if (! str_contains($raw, '://')) {
            $raw = 'https://'.$raw;
        }

        $parts = parse_url($raw);
        if (! is_array($parts)) {
            return null;
        }
        foreach (['user', 'pass', 'query', 'fragment'] as $forbidden) {
            if (isset($parts[$forbidden])) {
                return null;
            }
        }
        $path = (string) ($parts['path'] ?? '');
        if ($path !== '' && $path !== '/') {
            return null;
        }
        if (str_ends_with($raw, '?') || str_ends_with($raw, '#')) {
            return null;
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = HostNormalizer::normalize((string) ($parts['host'] ?? ''));
        if ($host === '' || ! self::hostAllowed($scheme, $host)) {
            return null;
        }

        $port = null;
        if (isset($parts['port'])) {
            $port = (int) $parts['port'];
            if ($port < 1) {
                return null;
            }
        }
        $defaultPort = $scheme === 'http' ? 80 : 443;
        $hostPart = str_contains($host, ':') ? '['.$host.']' : $host;

        $origin = $scheme.'://'.$hostPart.($port !== null && $port !== $defaultPort ? ':'.$port : '');

        // The origin is stored in string(255) columns.
        return strlen($origin) > self::MAX_LENGTH ? null : $origin;
    }

    /** `https://work.example:8443` becomes `work.example:8443`: the part after `@` in a home address. */
    public static function displayHost(string $origin): string
    {
        return (string) preg_replace('#^https?://#', '', $origin);
    }

    private static function hostAllowed(string $scheme, string $host): bool
    {
        if ($scheme === 'http') {
            return self::isLoopbackHost($host) && self::loopbackAllowed();
        }
        if ($scheme !== 'https') {
            return false;
        }
        if (self::isLoopbackHost($host)) {
            return self::loopbackAllowed();
        }
        if (filter_var($host, FILTER_VALIDATE_IP) !== false || str_contains($host, ':')) {
            return false;
        }

        return strlen($host) <= 253
            && preg_match('/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/', $host) === 1;
    }

    private static function isLoopbackHost(string $host): bool
    {
        return in_array($host, ['localhost', '127.0.0.1', '::1'], true);
    }

    private static function loopbackAllowed(): bool
    {
        return app()->environment('local', 'testing');
    }
}
