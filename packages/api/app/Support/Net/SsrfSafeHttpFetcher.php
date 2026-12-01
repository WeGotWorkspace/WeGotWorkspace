<?php

declare(strict_types=1);

namespace App\Support\Net;

use App\Services\Calendars\CappedSinkStream;
use App\Services\Calendars\HostIpResolver;
use GuzzleHttp\Psr7\Utils;
use Illuminate\Support\Facades\Http;
use Psr\Http\Message\ResponseInterface;

/**
 * GET a caller-chosen URL without reaching anything an outside visitor could
 * not reach. Shared by the ICS subscribe fetch and outside link previews.
 *
 * - http and https only; ports and URL user info as the caller allows
 * - every resolved address must pass {@see PublicIp::isPublic()}
 * - the connection is pinned to a checked address with CURLOPT_RESOLVE, so a
 *   second DNS answer (rebinding) is never used
 * - no proxy, no cookies, no Authorization header
 * - redirects are followed by hand and every hop is checked again
 * - the body goes through a {@see CappedSinkStream}
 */
final class SsrfSafeHttpFetcher
{
    /** A hop never starts with less of the caller's deadline left than this. */
    public const MIN_HOP_SECONDS = 1.0;

    public function __construct(private readonly HostIpResolver $resolver) {}

    /**
     * Follows redirects up to the caller's limit and returns the last answer,
     * whatever its status.
     *
     * @throws SafeFetchException
     */
    public function fetch(string $url, SafeFetchOptions $options): SafeFetchResponse
    {
        $this->assertTimeLeft($options);
        $safe = $this->assertSafeUrl($url, $options);

        for ($hop = 0; $hop <= $options->maxRedirects; $hop++) {
            $this->assertTimeLeft($options);
            $response = $this->request($safe['url'], $safe['ips'], $options);
            if ($response->status < 300 || $response->status >= 400 || $response->status === 304) {
                return $response;
            }

            $location = trim($response->header('Location'));
            if ($location === '') {
                throw new SafeFetchException(SafeFetchException::REDIRECT_WITHOUT_LOCATION);
            }
            if ($options->rewriteLocation !== null) {
                $location = ($options->rewriteLocation)($location);
            }
            $this->assertTimeLeft($options);
            $safe = $this->assertSafeUrl($this->absoluteUrl($safe['url'], $location), $options);
        }

        throw new SafeFetchException(SafeFetchException::TOO_MANY_REDIRECTS);
    }

    /**
     * Resolve once, reject private / reserved addresses, and return the
     * validated URL plus public IPs for DNS pinning. Callers must pin the
     * HTTP client to these IPs and must not resolve the host again (DNS rebinding).
     *
     * @return array{url: string, ips: list<string>}
     *
     * @throws SafeFetchException
     *
     * @psalm-taint-escape ssrf
     */
    public function assertSafeUrl(string $url, ?SafeFetchOptions $options = null): array
    {
        $parts = parse_url($url);
        if (! is_array($parts)) {
            throw new SafeFetchException(SafeFetchException::INVALID_URL);
        }

        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        if (! in_array($scheme, ['http', 'https'], true)) {
            throw new SafeFetchException(SafeFetchException::SCHEME);
        }

        $rawHost = (string) ($parts['host'] ?? '');
        $host = $this->resolver->normalizeHost($rawHost);
        if ($host === '') {
            throw new SafeFetchException(SafeFetchException::INVALID_URL);
        }

        if ($options !== null) {
            $this->assertCallerRules($parts, $scheme, $options);
            $normalized = HostNormalizer::normalize($rawHost);
            if (preg_match('/[^\x00-\x7f]/', $normalized) === 1) {
                throw new SafeFetchException(SafeFetchException::INVALID_URL);
            }
            if (preg_match('/[^\x00-\x7f]/', $rawHost) === 1) {
                // IDN: curl and DNS need the punycode spelling.
                $url = $this->withHost($url, $rawHost, $normalized);
                $host = $normalized;
            }
            if ($options->refuseHost !== null && ($options->refuseHost)($normalized)) {
                throw new SafeFetchException(SafeFetchException::REFUSED_HOST);
            }
            if ($options->refuseUrl !== null && ($options->refuseUrl)($url)) {
                throw new SafeFetchException(SafeFetchException::REFUSED_URL);
            }
        }

        $ips = $this->resolver->resolve($host);
        if ($ips === []) {
            throw new SafeFetchException(SafeFetchException::UNRESOLVABLE);
        }

        foreach ($ips as $ip) {
            if (! PublicIp::isPublic($ip)) {
                throw new SafeFetchException(SafeFetchException::NOT_PUBLIC);
            }
        }

        return ['url' => $url, 'ips' => $ips];
    }

    /**
     * cURL options for one hop. No `stream` key: that selects Guzzle's
     * StreamHandler, which drops CURLOPT_RESOLVE and resolves DNS again.
     * The sink aborts the transfer with a short write once the body crosses the cap.
     * `proxy` and CURLOPT_NOPROXY ignore HTTP_PROXY/HTTPS_PROXY so the DNS pin is not skipped.
     *
     * @return array<string, mixed>
     */
    public function requestOptions(string $host, int $port, string $connectIp, SafeFetchOptions $options): array
    {
        $timeout = (float) $options->timeoutSeconds;
        $connectTimeout = (float) $options->connectTimeoutSeconds;
        if ($options->deadline !== null) {
            $left = $options->deadline->remaining();
            $timeout = min($timeout, $left);
            $connectTimeout = min($connectTimeout, $left);
        }

        return [
            'allow_redirects' => false,
            'cookies' => false,
            'timeout' => $timeout,
            'connect_timeout' => $connectTimeout,
            'proxy' => '',
            'sink' => new CappedSinkStream(
                Utils::streamFor(Utils::tryFopen('php://temp', 'w+')),
                $options->maxBytes,
            ),
            'curl' => [
                CURLOPT_RESOLVE => [$host.':'.$port.':'.$connectIp],
                CURLOPT_PROXY => '',
                CURLOPT_NOPROXY => '*',
            ],
        ];
    }

    /**
     * @throws SafeFetchException
     */
    private function assertTimeLeft(SafeFetchOptions $options): void
    {
        if ($options->deadline !== null && ! $options->deadline->allows(self::MIN_HOP_SECONDS)) {
            throw new SafeFetchException(SafeFetchException::DEADLINE);
        }
    }

    /**
     * @param  array<string, mixed>  $parts
     */
    private function assertCallerRules(array $parts, string $scheme, SafeFetchOptions $options): void
    {
        if ($options->rejectUserInfo && (isset($parts['user']) || isset($parts['pass']))) {
            throw new SafeFetchException(SafeFetchException::USER_INFO);
        }
        if ($options->allowedPorts !== null) {
            $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'http' ? 80 : 443);
            if (! in_array($port, $options->allowedPorts, true)) {
                throw new SafeFetchException(SafeFetchException::PORT);
            }
        }
    }

    /**
     * @param  list<string>  $validatedIps
     *
     * @throws SafeFetchException
     */
    private function request(string $url, array $validatedIps, SafeFetchOptions $options): SafeFetchResponse
    {
        $parts = parse_url($url);
        $parts = is_array($parts) ? $parts : [];
        $host = $this->resolver->normalizeHost((string) ($parts['host'] ?? ''));
        $scheme = strtolower((string) ($parts['scheme'] ?? 'https'));
        $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'http' ? 80 : 443);
        $connectIp = $validatedIps[0] ?? $host;
        $requestOptions = $this->requestOptions($host, $port, $connectIp, $options);
        /** @var CappedSinkStream $sink */
        $sink = $requestOptions['sink'];
        /** @var ResponseInterface|null $head */
        $head = null;
        if ($options->truncateAtCap) {
            // Keeps status and headers when the cap aborts the transfer mid-body.
            $requestOptions['on_headers'] = static function (ResponseInterface $response) use (&$head): void {
                $head = $response;
            };
        }

        try {
            $response = Http::withOptions($requestOptions)->withHeaders($options->headers)->get($url);
        } catch (\Throwable) {
            if ($sink->tooLarge && $options->truncateAtCap && $head instanceof ResponseInterface) {
                $sink->rewind();

                return new SafeFetchResponse($url, $head->getStatusCode(), $this->headersOf($head), $sink->getContents(), true);
            }
            throw new SafeFetchException($sink->tooLarge ? SafeFetchException::TOO_LARGE : SafeFetchException::TRANSPORT);
        }

        $headers = $this->headersOf($response->toPsrResponse());
        $length = $headers['content-length'] ?? null;
        if (! $options->truncateAtCap && is_numeric($length) && (int) $length > $options->maxBytes) {
            throw new SafeFetchException(SafeFetchException::TOO_LARGE);
        }

        $body = $response->body();
        $truncated = false;
        if (strlen($body) > $options->maxBytes) {
            if (! $options->truncateAtCap) {
                throw new SafeFetchException(SafeFetchException::TOO_LARGE);
            }
            $body = substr($body, 0, $options->maxBytes);
            $truncated = true;
        }

        return new SafeFetchResponse($url, $response->status(), $headers, $body, $truncated);
    }

    /**
     * @return array<string, string>
     */
    private function headersOf(ResponseInterface $response): array
    {
        $headers = [];
        foreach ($response->getHeaders() as $name => $values) {
            $headers[strtolower((string) $name)] = (string) ($values[0] ?? '');
        }

        return $headers;
    }

    private function withHost(string $url, string $rawHost, string $host): string
    {
        $at = strpos($url, $rawHost);

        return $at === false ? $url : substr_replace($url, $host, $at, strlen($rawHost));
    }

    /**
     * @throws SafeFetchException
     */
    private function absoluteUrl(string $current, string $location): string
    {
        if (preg_match('#^[a-z][a-z0-9+.-]*:#i', $location) === 1) {
            return $location;
        }

        $base = parse_url($current);
        if (! is_array($base) || ! isset($base['scheme'], $base['host'])) {
            throw new SafeFetchException(SafeFetchException::INVALID_URL);
        }

        $origin = $base['scheme'].'://'.$base['host'];
        if (isset($base['port'])) {
            $origin .= ':'.$base['port'];
        }

        if (str_starts_with($location, '//')) {
            return $base['scheme'].':'.$location;
        }
        if (str_starts_with($location, '/')) {
            return $origin.$location;
        }

        $path = (string) ($base['path'] ?? '/');
        $dir = str_contains($path, '/') ? substr($path, 0, (int) strrpos($path, '/') + 1) : '/';

        return $origin.$dir.$location;
    }
}
