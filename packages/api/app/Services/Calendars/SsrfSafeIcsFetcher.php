<?php

declare(strict_types=1);

namespace App\Services\Calendars;

use App\Exceptions\ApiHttpException;
use App\Services\VObject\VObjectPayloadGuard;
use App\Support\Net\SafeFetchException;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SsrfSafeHttpFetcher;

/**
 * Fetches a remote ICS / webcal URL through {@see SsrfSafeHttpFetcher}
 * (scheme, resolved IPs, DNS pin, redirect re-validation) and the existing
 * {@see VObjectPayloadGuard} size cap. This class only adds webcal handling
 * and the calendar wording of each refusal.
 */
final class SsrfSafeIcsFetcher
{
    public const MAX_REDIRECTS = 5;

    private const TIMEOUT_SECONDS = 15;

    private const CONNECT_TIMEOUT_SECONDS = 5;

    private readonly SsrfSafeHttpFetcher $http;

    public function __construct(
        HostIpResolver $resolver,
        private readonly VObjectPayloadGuard $payloadGuard,
    ) {
        $this->http = new SsrfSafeHttpFetcher($resolver);
    }

    public function normalizeUrl(string $url): string
    {
        $url = trim($url);
        if ($url === '') {
            throw new ApiHttpException(400, 'url is required.', 'bad_request');
        }

        return self::webcalToHttps($url);
    }

    public function fetch(string $url): string
    {
        try {
            $response = $this->http->fetch($this->normalizeUrl($url), $this->options());
        } catch (SafeFetchException $exception) {
            throw $this->toApiException($exception);
        }

        if (! $response->successful()) {
            throw new ApiHttpException(400, 'Could not fetch the calendar feed.', 'bad_request');
        }

        $this->payloadGuard->assertIcsSize($response->body);

        return $response->body;
    }

    /**
     * Resolve once, reject private / reserved addresses, and return the
     * validated URL plus public IPs for DNS pinning.
     *
     * @return array{url: string, ips: list<string>}
     *
     * @psalm-taint-escape ssrf
     */
    public function assertSafeUrl(string $url): array
    {
        try {
            return $this->http->assertSafeUrl($url);
        } catch (SafeFetchException $exception) {
            throw $this->toApiException($exception);
        }
    }

    /**
     * @return array<string, mixed>
     */
    public function requestOptions(string $host, int $port, string $connectIp): array
    {
        return $this->http->requestOptions($host, $port, $connectIp, $this->options());
    }

    private function options(): SafeFetchOptions
    {
        return new SafeFetchOptions(
            maxBytes: VObjectPayloadGuard::MAX_ICS_BYTES,
            maxRedirects: self::MAX_REDIRECTS,
            timeoutSeconds: self::TIMEOUT_SECONDS,
            connectTimeoutSeconds: self::CONNECT_TIMEOUT_SECONDS,
            headers: ['Accept' => 'text/calendar, text/plain, */*'],
            rewriteLocation: self::webcalToHttps(...),
        );
    }

    private static function webcalToHttps(string $url): string
    {
        if (preg_match('#^webcals?://#i', $url) === 1) {
            return 'https://'.substr($url, (int) strpos($url, '://') + 3);
        }

        return $url;
    }

    private function toApiException(SafeFetchException $exception): ApiHttpException
    {
        return match ($exception->reason) {
            SafeFetchException::SCHEME => new ApiHttpException(400, 'Only http and https calendar feed URLs are accepted.', 'bad_request'),
            SafeFetchException::UNRESOLVABLE => new ApiHttpException(400, 'Could not resolve the calendar feed host.', 'bad_request'),
            SafeFetchException::NOT_PUBLIC,
            SafeFetchException::REFUSED_HOST,
            SafeFetchException::REFUSED_URL,
            SafeFetchException::PORT,
            SafeFetchException::USER_INFO => new ApiHttpException(400, 'This URL is not allowed.', 'bad_request'),
            SafeFetchException::REDIRECT_WITHOUT_LOCATION => new ApiHttpException(400, 'The calendar feed redirected without a Location header.', 'bad_request'),
            SafeFetchException::TOO_MANY_REDIRECTS => new ApiHttpException(400, 'The calendar feed redirected too many times.', 'bad_request'),
            SafeFetchException::TOO_LARGE => new ApiHttpException(
                413,
                'iCalendar payload exceeds the maximum allowed size of '.VObjectPayloadGuard::MAX_ICS_BYTES.' bytes.',
                'payload_too_large',
            ),
            SafeFetchException::TRANSPORT,
            SafeFetchException::DEADLINE => new ApiHttpException(400, 'Could not fetch the calendar feed.', 'bad_request'),
            default => new ApiHttpException(400, 'url is not a valid calendar feed URL.', 'bad_request'),
        };
    }
}
