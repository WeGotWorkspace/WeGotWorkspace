<?php

declare(strict_types=1);

namespace App\Services\Federation\Provider;

use App\Support\Net\SafeFetchException;
use App\Support\Net\SafeFetchOptions;
use App\Support\Net\SsrfSafeHttpFetcher;

/**
 * GET of one client metadata document through the shared SSRF-safe fetcher:
 * https only, the port of the client id's own origin, public addresses only,
 * pinned connection, no redirects, 5 s, body cap with abort while streaming.
 */
final class ClientMetadataFetcher
{
    public const MAX_BYTES = 16384;

    public function __construct(private readonly SsrfSafeHttpFetcher $fetcher) {}

    /**
     * @return array<string, mixed>
     *
     * @throws ProviderException
     */
    public function fetch(string $clientId): array
    {
        $parts = parse_url($clientId);
        $port = is_array($parts) && isset($parts['port']) ? (int) $parts['port'] : 443;
        $options = new SafeFetchOptions(
            maxBytes: self::MAX_BYTES,
            maxRedirects: 0,
            timeoutSeconds: 5,
            connectTimeoutSeconds: 5,
            headers: ['Accept' => 'application/json', 'User-Agent' => 'WeGotWorkspace-OIDC/1.0'],
            allowedPorts: [$port],
            rejectUserInfo: true,
            refuseUrl: static fn (string $url): bool => ! str_starts_with(strtolower($url), 'https://'),
        );
        try {
            $response = $this->fetcher->fetch($clientId, $options);
        } catch (SafeFetchException) {
            throw new ProviderException('invalid_client', 'The client metadata document could not be fetched.', 400);
        }
        if ($response->status !== 200) {
            throw new ProviderException('invalid_client', 'The client metadata document could not be fetched.', 400);
        }
        $type = strtolower($response->header('content-type'));
        if (! str_contains($type, 'application/json') && ! str_contains($type, '+json')) {
            throw new ProviderException('invalid_client', 'The client metadata document must be application/json.', 400);
        }
        $decoded = json_decode($response->body, true);
        if (! is_array($decoded) || array_is_list($decoded)) {
            throw new ProviderException('invalid_client', 'The client metadata document is not a JSON object.', 400);
        }

        return $decoded;
    }
}
