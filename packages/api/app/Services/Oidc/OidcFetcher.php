<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use App\Services\Mcp\PublicHostResolver;
use App\Support\Net\PinnedJsonFetcher;
use App\Support\Net\PublicIp;
use App\Support\Net\SafeFetchException;

/**
 * The one door the relying-party layer uses to reach another workspace or
 * identity provider: discovery, key set and token endpoint.
 *
 * A URL is fetched only when
 * - it is `https` on exactly the origin (host and port) of the approved
 *   issuer, or `http` to a loopback address when APP_ENV is `local` or
 *   `testing` (two-instance tests),
 * - it carries no user info,
 * - the name resolves, and every resolved address is public
 *   ({@see PublicIp::isPublic()}); loopback counts only in that dev case.
 * The connection is then pinned to the first checked address, with no
 * redirects, a 5 second limit and a streamed byte cap
 * ({@see PinnedJsonFetcher}).
 */
final class OidcFetcher
{
    public const TIMEOUT_SECONDS = 5;

    public const DISCOVERY_MAX_BYTES = 65536;

    public const KEYS_MAX_BYTES = 262144;

    public const TOKEN_MAX_BYTES = 65536;

    public function __construct(
        private readonly PinnedJsonFetcher $fetcher,
        private readonly PublicHostResolver $dns,
    ) {}

    /**
     * `scheme://host[:port]` in lower case with the default port left out, or
     * null for anything that is not an http(s) URL with a host and no user info.
     */
    public static function originOf(string $url): ?string
    {
        $parts = parse_url($url);
        if (! is_array($parts) || isset($parts['user']) || isset($parts['pass'])) {
            return null;
        }
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = strtolower((string) ($parts['host'] ?? ''));
        if (! in_array($scheme, ['http', 'https'], true) || $host === '') {
            return null;
        }
        $port = isset($parts['port']) ? (int) $parts['port'] : null;
        if ($port !== null && $port < 1) {
            return null;
        }
        $default = $scheme === 'https' ? 443 : 80;
        $suffix = $port !== null && $port !== $default ? ':'.$port : '';

        return $scheme.'://'.$host.$suffix;
    }

    public static function loopbackAllowed(): bool
    {
        return app()->environment(['local', 'testing']);
    }

    /**
     * @return array<string, mixed>
     *
     * @throws SafeFetchException
     */
    public function getJson(string $url, string $issuerOrigin, int $maxBytes): array
    {
        $pin = $this->pin($url, $issuerOrigin);

        return $this->fetcher->request(
            $url,
            $pin['host'],
            $pin['port'],
            $pin['ip'],
            $maxBytes,
            self::TIMEOUT_SECONDS,
            ['User-Agent' => 'WeGotWorkspace-OIDC/1.0'],
        );
    }

    /**
     * @param  array<string, string>  $form
     * @param  array<string, string>  $headers
     * @return array<string, mixed>
     *
     * @throws SafeFetchException
     */
    public function postForm(string $url, string $issuerOrigin, array $form, array $headers, int $maxBytes): array
    {
        $pin = $this->pin($url, $issuerOrigin);

        return $this->fetcher->request(
            $url,
            $pin['host'],
            $pin['port'],
            $pin['ip'],
            $maxBytes,
            self::TIMEOUT_SECONDS,
            ['User-Agent' => 'WeGotWorkspace-OIDC/1.0'] + $headers,
            $form,
        );
    }

    /**
     * @return array{host: string, port: int, ip: string}
     *
     * @throws SafeFetchException
     *
     * @psalm-taint-escape ssrf
     */
    private function pin(string $url, string $issuerOrigin): array
    {
        $origin = self::originOf($url);
        if ($origin === null) {
            throw new SafeFetchException(SafeFetchException::INVALID_URL);
        }
        if ($origin !== $issuerOrigin) {
            throw new SafeFetchException(SafeFetchException::REFUSED_URL);
        }
        $parts = parse_url($url);
        $parts = is_array($parts) ? $parts : [];
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = trim(strtolower((string) ($parts['host'] ?? '')), '[]');
        $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);

        $loopbackHost = in_array($host, ['localhost', '127.0.0.1', '::1'], true);
        $devLoopback = self::loopbackAllowed() && $loopbackHost;
        if ($scheme === 'http' && ! $devLoopback) {
            throw new SafeFetchException(SafeFetchException::SCHEME);
        }

        $ips = $this->dns->resolve($host);
        if ($ips === []) {
            throw new SafeFetchException(SafeFetchException::UNRESOLVABLE);
        }
        foreach ($ips as $ip) {
            if (! PublicIp::isPublic($ip) && ! ($devLoopback && self::isLoopback($ip))) {
                throw new SafeFetchException(SafeFetchException::NOT_PUBLIC);
            }
        }

        return ['host' => $host, 'port' => $port, 'ip' => $ips[0]];
    }

    private static function isLoopback(string $ip): bool
    {
        $ip = trim($ip, '[]');

        return $ip === '::1' || str_starts_with($ip, '127.');
    }
}
