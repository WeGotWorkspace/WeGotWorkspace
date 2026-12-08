<?php

declare(strict_types=1);

namespace App\Services\Federation\Host;

use App\Services\Calendars\CappedSinkStream;
use App\Support\Net\SafeFetchException;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SsrfSafeHttpFetcher;
use GuzzleHttp\Psr7\Utils;
use Illuminate\Support\Facades\Http;

/**
 * Reads `/.well-known/openid-configuration` of a workspace address through the shared SSRF-safe
 * fetcher: public addresses only, pinned connection, no redirects, 5 s, a 64 KiB streamed cap, and
 * only the port the admin typed. An address that is not https never gets here
 * ({@see WorkspaceAddress}); the one exception is plain http to a loopback name when APP_ENV is
 * `local` or `testing`, for two instances on one machine.
 */
final class HttpPartnerDiscovery implements PartnerDiscovery
{
    public const MAX_BYTES = 65536;

    private const TIMEOUT_SECONDS = 5;

    public function __construct(private readonly SsrfSafeHttpFetcher $fetcher) {}

    public function fetch(string $address): array
    {
        $url = $address.'/.well-known/openid-configuration';
        $body = $this->isLoopback($address)
            ? $this->fetchLoopback($url)
            : $this->fetchPublic($address, $url);

        $decoded = json_decode($body, true);
        if (! is_array($decoded) || array_is_list($decoded)) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::INVALID, 'The discovery document is not a JSON object.');
        }

        return $decoded;
    }

    private function fetchPublic(string $address, string $url): string
    {
        $port = (int) (parse_url($address, PHP_URL_PORT) ?: 443);
        try {
            $response = $this->fetcher->fetch($url, new SafeFetchOptions(
                maxBytes: self::MAX_BYTES,
                maxRedirects: 0,
                timeoutSeconds: self::TIMEOUT_SECONDS,
                connectTimeoutSeconds: self::TIMEOUT_SECONDS,
                headers: ['Accept' => 'application/json'],
                allowedPorts: [$port],
                rejectUserInfo: true,
                refuseUrl: static fn (string $hop): bool => ! str_starts_with(strtolower($hop), 'https://'),
            ));
        } catch (SafeFetchException $e) {
            throw new PartnerDiscoveryException(
                in_array($e->reason, [SafeFetchException::NOT_PUBLIC, SafeFetchException::UNRESOLVABLE], true)
                    ? PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE
                    : PartnerDiscoveryException::UNREACHABLE,
            );
        }

        return $this->acceptedBody($response->status, $response->header('content-type'), $response->body);
    }

    private function fetchLoopback(string $url): string
    {
        if (! app()->environment('local', 'testing')) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::PRIVATE_OR_UNRESOLVABLE);
        }
        $sink = new CappedSinkStream(Utils::streamFor(Utils::tryFopen('php://temp', 'w+')), self::MAX_BYTES);
        try {
            $response = Http::withOptions([
                'allow_redirects' => false,
                'cookies' => false,
                'timeout' => self::TIMEOUT_SECONDS,
                'connect_timeout' => self::TIMEOUT_SECONDS,
                'proxy' => '',
                'sink' => $sink,
            ])->acceptJson()->get($url);
        } catch (\Throwable) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::UNREACHABLE);
        }

        return $this->acceptedBody($response->status(), (string) $response->header('Content-Type'), $response->body());
    }

    private function acceptedBody(int $status, string $contentType, string $body): string
    {
        if ($status !== 200 || stripos($contentType, 'application/json') !== 0 || strlen($body) > self::MAX_BYTES) {
            throw new PartnerDiscoveryException(PartnerDiscoveryException::UNREACHABLE);
        }

        return $body;
    }

    private function isLoopback(string $address): bool
    {
        return in_array(trim((string) parse_url($address, PHP_URL_HOST), '[]'), ['localhost', '127.0.0.1', '::1'], true);
    }
}
