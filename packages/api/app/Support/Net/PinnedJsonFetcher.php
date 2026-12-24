<?php

declare(strict_types=1);

namespace App\Support\Net;

use App\Services\Calendars\CappedSinkStream;
use GuzzleHttp\Exception\RequestException as GuzzleRequestException;
use GuzzleHttp\Exception\TransferException;
use GuzzleHttp\Psr7\Utils;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\RequestException;
use Illuminate\Support\Facades\Http;
use Throwable;

/**
 * One JSON request to an address that the caller has already checked and
 * chosen. Shared by the MCP client-metadata fetch and the OIDC layer.
 *
 * The caller decides whether the URL may be fetched (scheme, host, port,
 * public address, rate limits) and passes the one address to connect to. This
 * class only guarantees how the request is made:
 *
 * - the connection is pinned to that address with CURLOPT_RESOLVE, so DNS
 *   cannot change between check and connect
 * - no redirects, no proxy, no cookies, cURL limited to the URL's scheme
 * - connect and total timeout
 * - the body is cut off while it streams (progress callback), a declared
 *   Content-Length over the cap is refused, and so is a longer body
 * - the answer must be 200 with a JSON content type that decodes to an object
 *
 * Reads the answer through Laravel's HTTP client, so tests can fake it.
 */
final class PinnedJsonFetcher
{
    /**
     * @param  array<string, string>  $headers
     * @param  array<string, string>|null  $form  Sent as an application/x-www-form-urlencoded POST when set.
     * @return array<string, mixed>
     *
     * @throws SafeFetchException
     *
     * @psalm-taint-escape ssrf
     */
    public function request(
        string $url,
        string $host,
        int $port,
        string $pinnedIp,
        int $maxBytes,
        int $timeoutSeconds,
        array $headers = [],
        ?array $form = null,
    ): array {
        $scheme = strtolower((string) parse_url($url, PHP_URL_SCHEME));

        // The sink refuses bytes past the cap at once; the progress callback in
        // httpOptions() is the second line, but cURL only calls it about once a second.
        $sink = new CappedSinkStream(Utils::streamFor(Utils::tryFopen('php://temp', 'w+')), $maxBytes);

        try {
            $client = Http::withOptions(['sink' => $sink] + self::httpOptions($host, $port, $pinnedIp, $maxBytes, $scheme))
                ->timeout($timeoutSeconds)
                ->connectTimeout($timeoutSeconds)
                ->withHeaders($headers + ['Accept' => 'application/json']);
            $response = $form === null
                ? $client->get($url)
                : $client->asForm()->post($url, $form);
        } catch (Throwable $e) {
            if (! self::isTransportFailure($e)) {
                throw $e;
            }
            if ($sink->tooLarge) {
                throw new SafeFetchException(SafeFetchException::TOO_LARGE);
            }
            throw self::failure($e);
        }

        if ($response->status() !== 200) {
            throw new SafeFetchException(SafeFetchException::STATUS);
        }
        $contentType = strtolower((string) $response->header('Content-Type'));
        if (! str_contains($contentType, 'application/json') && ! str_contains($contentType, '+json')) {
            throw new SafeFetchException(SafeFetchException::CONTENT_TYPE);
        }
        $declared = $response->header('Content-Length');
        if (ctype_digit($declared) && (int) $declared > $maxBytes) {
            throw new SafeFetchException(SafeFetchException::TOO_LARGE);
        }
        $body = $response->body();
        if (strlen($body) > $maxBytes) {
            throw new SafeFetchException(SafeFetchException::TOO_LARGE);
        }
        $decoded = json_decode($body, true);
        if (! is_array($decoded)) {
            throw new SafeFetchException(SafeFetchException::INVALID_JSON);
        }

        return $decoded;
    }

    /**
     * `proxy` and CURLOPT_NOPROXY ignore HTTP_PROXY/HTTPS_PROXY so CURLOPT_RESOLVE is honored.
     *
     * @return array<string, mixed>
     */
    public static function httpOptions(string $host, int $port, string $pinned, int $maxBytes, string $scheme = 'https'): array
    {
        return [
            'allow_redirects' => false,
            'cookies' => false,
            'protocols' => [$scheme],
            'progress' => static function (int $downloadTotal, int $downloaded, int $uploadTotal, int $uploaded) use ($maxBytes): void {
                self::abortIfOversized($downloadTotal, $downloaded, $maxBytes);
            },
            'proxy' => '',
            'curl' => [
                CURLOPT_RESOLVE => [self::curlResolveEntry($host, $port, $pinned)],
                CURLOPT_PROXY => '',
                CURLOPT_NOPROXY => '*',
            ],
        ];
    }

    public static function curlResolveEntry(string $host, int $port, string $pinned): string
    {
        $address = str_contains($pinned, ':') ? '['.trim($pinned, '[]').']' : $pinned;

        return $host.':'.$port.':'.$address;
    }

    /**
     * @throws SafeFetchException
     */
    public static function abortIfOversized(int $downloadTotal, int $downloaded, int $maxBytes): void
    {
        if ($downloadTotal > $maxBytes || $downloaded > $maxBytes) {
            throw new SafeFetchException(SafeFetchException::TOO_LARGE);
        }
    }

    /**
     * Maps whatever the transport threw to a refusal reason: a size abort
     * (ours, or cURL's callback abort) is `too_large`, the rest `transport`.
     */
    public static function failure(Throwable $error): SafeFetchException
    {
        for ($current = $error; $current instanceof Throwable; $current = $current->getPrevious()) {
            if ($current instanceof SafeFetchException) {
                return $current;
            }
        }
        if (self::isCallbackAbort($error)) {
            return new SafeFetchException(SafeFetchException::TOO_LARGE);
        }

        return new SafeFetchException(SafeFetchException::TRANSPORT);
    }

    /** A programming error is not a failed transfer and must not be hidden as one. */
    private static function isTransportFailure(Throwable $error): bool
    {
        return $error instanceof SafeFetchException
            || $error instanceof ConnectionException
            || $error instanceof RequestException
            || $error instanceof TransferException;
    }

    private static function isCallbackAbort(Throwable $error): bool
    {
        $abort = defined('CURLE_ABORTED_BY_CALLBACK') ? CURLE_ABORTED_BY_CALLBACK : 42;
        for ($current = $error; $current instanceof Throwable; $current = $current->getPrevious()) {
            if (! $current instanceof GuzzleRequestException) {
                continue;
            }
            $errno = $current->getHandlerContext()['errno'] ?? null;

            return is_int($errno) && $errno === $abort;
        }

        return false;
    }
}
