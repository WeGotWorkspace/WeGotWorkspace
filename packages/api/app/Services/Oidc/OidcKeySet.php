<?php

declare(strict_types=1);

namespace App\Services\Oidc;

use App\Models\OidcIssuer;
use App\Support\Net\SafeFetchException;
use Illuminate\Support\Facades\DB;

/**
 * Signing keys of one issuer, cached in the database.
 *
 * A token with a `kid` that is not cached causes one refetch, and only when
 * this process wins a conditional update of `jwks_claimed_at` that is older
 * than {@see REFETCH_SECONDS}. The cap therefore lives in the database, not in
 * process memory that PHP-FPM discards after each request, and a flood of
 * made-up `kid` values costs at most one fetch per window. A key set holds at
 * most {@see MAX_KEYS} keys; a larger one is refused as a whole.
 */
final class OidcKeySet implements OidcKeyResolver
{
    public const REFETCH_SECONDS = 300;

    /** A cached set older than this is refreshed when next used (best effort, same cap). */
    public const STALE_SECONDS = 3600;

    public const MAX_KEYS = 20;

    public function __construct(private readonly OidcFetcher $fetcher) {}

    public function keyFor(OidcProviderMetadata $metadata, string $kid): ?array
    {
        $row = OidcIssuer::query()->where('issuer', $metadata->issuer)->first();
        if (! $row instanceof OidcIssuer) {
            throw new OidcException(OidcException::KEYS_UNAVAILABLE);
        }

        $keys = $this->cachedKeys($row);
        $stale = $row->jwks_fetched_at === null
            || $row->jwks_fetched_at->lt(now()->subSeconds(self::STALE_SECONDS));
        if (isset($keys[$kid]) && ! $stale) {
            return $keys[$kid];
        }

        if ($this->claim($row)) {
            try {
                $keys = $this->fetch($row, $metadata);
            } catch (OidcException $e) {
                if ($keys === [] || ! isset($keys[$kid])) {
                    throw $e;
                }
            }
        }

        return $keys[$kid] ?? null;
    }

    /**
     * @return array<string, array{kid: string, type: string, pem: string}>
     */
    private function cachedKeys(OidcIssuer $row): array
    {
        if ($row->jwks === null) {
            return [];
        }
        $set = json_decode($row->jwks, true);

        return is_array($set) ? $this->parseSet($set) : [];
    }

    private function claim(OidcIssuer $row): bool
    {
        return OidcIssuer::query()
            ->where('id', $row->id)
            ->where(static function ($query): void {
                $query->whereNull('jwks_claimed_at')
                    ->orWhere('jwks_claimed_at', '<=', now()->subSeconds(self::REFETCH_SECONDS));
            })
            ->update(['jwks_claimed_at' => now()]) === 1;
    }

    /**
     * @return array<string, array{kid: string, type: string, pem: string}>
     *
     * @throws OidcException
     */
    private function fetch(OidcIssuer $row, OidcProviderMetadata $metadata): array
    {
        $origin = OidcFetcher::originOf($metadata->issuer);
        if ($origin === null) {
            throw new OidcException(OidcException::KEYS_UNAVAILABLE);
        }
        try {
            $document = $this->fetcher->getJson($metadata->jwksUri, $origin, OidcFetcher::KEYS_MAX_BYTES);
        } catch (SafeFetchException $e) {
            throw new OidcException(OidcException::KEYS_UNAVAILABLE, $e);
        }
        $keys = $this->parseSet($document);
        if ($keys === []) {
            throw new OidcException(OidcException::KEYS_UNAVAILABLE);
        }

        DB::connection('wgw')->table('oidc_issuers')->where('id', $row->id)->update([
            'jwks' => json_encode($document, JSON_THROW_ON_ERROR),
            'jwks_fetched_at' => now(),
        ]);

        return $keys;
    }

    /**
     * @param  array<mixed>  $document
     * @return array<string, array{kid: string, type: string, pem: string}>
     *
     * @throws OidcException
     */
    private function parseSet(array $document): array
    {
        $list = $document['keys'] ?? null;
        if (! is_array($list)) {
            return [];
        }
        if (count($list) > self::MAX_KEYS) {
            throw new OidcException(OidcException::KEYS_UNAVAILABLE);
        }
        $keys = [];
        foreach ($list as $jwk) {
            $key = is_array($jwk) ? OidcJwk::parse($jwk) : null;
            if ($key !== null) {
                $keys[$key['kid']] = $key;
            }
        }

        return $keys;
    }
}
