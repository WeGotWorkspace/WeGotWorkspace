<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use App\Models\OidcIssuer;
use App\Support\Net\SafeFetchException;
use Illuminate\Support\Facades\DB;

/**
 * Discovery with issuer pinning. The caller names the issuer it approved; the
 * document must say the same issuer, byte for byte, and every endpoint must
 * sit on the issuer's origin, so a hostile document cannot send a browser or a
 * server request to another host.
 *
 * The document is cached per issuer. Every network fetch first wins a
 * conditional update of `metadata_claimed_at` in the database, so a caller
 * cannot make the host refetch more than once per {@see REFETCH_SECONDS}.
 */
final class OidcDiscovery
{
    /** Least time between two discovery fetches of one issuer. */
    public const REFETCH_SECONDS = 30;

    /** A cached document older than this is refreshed when it is next used (best effort). */
    public const STALE_SECONDS = 86400;

    public function __construct(private readonly OidcFetcher $fetcher) {}

    /**
     * The cached document, fetched once when none is cached yet.
     *
     * @throws OidcException
     */
    public function metadata(string $issuer): OidcProviderMetadata
    {
        $row = $this->row($issuer);
        $cached = $this->cached($row);
        if ($cached === null) {
            return $this->fetchClaimed($row);
        }
        $fetchedAt = $row->metadata_fetched_at;
        if ($fetchedAt !== null && $fetchedAt->lt(now()->subSeconds(self::STALE_SECONDS))) {
            try {
                return $this->fetchClaimed($row);
            } catch (OidcException) {
                // The cached document keeps working while the provider is away.
            }
        }

        return $cached;
    }

    /**
     * Fetch now (an admin adding a partner), still bound by the refetch cap.
     *
     * @throws OidcException
     */
    public function refresh(string $issuer): OidcProviderMetadata
    {
        return $this->fetchClaimed($this->row($issuer));
    }

    /**
     * The issuer an admin may approve: an origin, optionally with a path, no
     * query, fragment or user info.
     */
    public static function assertValidIssuer(string $issuer): string
    {
        $parts = parse_url($issuer);
        $origin = OidcFetcher::originOf($issuer);
        if ($origin === null || strlen($issuer) > 255 || ! is_array($parts)
            || isset($parts['query']) || isset($parts['fragment'])
            || str_contains($issuer, '?') || str_contains($issuer, '#')
            || ! str_starts_with($issuer, $origin)) {
            throw new OidcException(OidcException::INVALID_ISSUER);
        }
        if (strtolower((string) ($parts['scheme'] ?? '')) === 'http') {
            $host = trim(strtolower((string) ($parts['host'] ?? '')), '[]');
            if (! OidcFetcher::loopbackAllowed() || ! in_array($host, ['localhost', '127.0.0.1', '::1'], true)) {
                throw new OidcException(OidcException::INVALID_ISSUER);
            }
        }

        return $origin;
    }

    private function row(string $issuer): OidcIssuer
    {
        self::assertValidIssuer($issuer);
        $row = OidcIssuer::query()->where('issuer', $issuer)->first();
        if ($row instanceof OidcIssuer) {
            return $row;
        }
        OidcIssuer::query()->insertOrIgnore(['issuer' => $issuer, 'created_at' => now()]);

        return OidcIssuer::query()->where('issuer', $issuer)->firstOrFail();
    }

    private function cached(OidcIssuer $row): ?OidcProviderMetadata
    {
        if ($row->metadata === null) {
            return null;
        }
        $data = json_decode($row->metadata, true);

        return is_array($data) ? OidcProviderMetadata::fromArray($data) : null;
    }

    /**
     * @throws OidcException
     */
    private function fetchClaimed(OidcIssuer $row): OidcProviderMetadata
    {
        $claimed = OidcIssuer::query()
            ->where('id', $row->id)
            ->where(static function ($query): void {
                $query->whereNull('metadata_claimed_at')
                    ->orWhere('metadata_claimed_at', '<=', now()->subSeconds(self::REFETCH_SECONDS));
            })
            ->update(['metadata_claimed_at' => now()]);
        if ($claimed !== 1) {
            throw new OidcException(OidcException::DISCOVERY_THROTTLED);
        }

        $issuer = $row->issuer;
        $origin = self::assertValidIssuer($issuer);
        $url = rtrim($issuer, '/').'/.well-known/openid-configuration';
        try {
            $document = $this->fetcher->getJson($url, $origin, OidcFetcher::DISCOVERY_MAX_BYTES);
        } catch (SafeFetchException $e) {
            throw new OidcException(OidcException::DISCOVERY_FAILED, $e);
        }
        $metadata = $this->validated($document, $issuer, $origin);

        DB::connection('wgw')->table('oidc_issuers')->where('id', $row->id)->update([
            'metadata' => json_encode($metadata->toArray(), JSON_THROW_ON_ERROR),
            'metadata_fetched_at' => now(),
        ]);
        $row->refresh();

        return $metadata;
    }

    /**
     * @param  array<string, mixed>  $document
     *
     * @throws OidcException
     */
    private function validated(array $document, string $issuer, string $origin): OidcProviderMetadata
    {
        $claimed = $document['issuer'] ?? null;
        if (! is_string($claimed)) {
            throw new OidcException(OidcException::MALFORMED_METADATA);
        }
        if ($claimed !== $issuer) {
            throw new OidcException(OidcException::ISSUER_MISMATCH);
        }
        $endpoints = [];
        foreach (['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as $key) {
            $value = $document[$key] ?? null;
            if (! is_string($value) || $value === '' || str_contains($value, '#')) {
                throw new OidcException(OidcException::MALFORMED_METADATA);
            }
            if (OidcFetcher::originOf($value) !== $origin) {
                throw new OidcException(OidcException::FOREIGN_ENDPOINT);
            }
            $endpoints[$key] = $value;
        }

        return new OidcProviderMetadata(
            $issuer,
            $endpoints['authorization_endpoint'],
            $endpoints['token_endpoint'],
            $endpoints['jwks_uri'],
            ($document['authorization_response_iss_parameter_supported'] ?? false) === true,
            OidcProviderMetadata::stringList($document['token_endpoint_auth_methods_supported'] ?? null),
            OidcProviderMetadata::stringList($document['code_challenge_methods_supported'] ?? null),
        );
    }
}
